"""Offline Fivefold static rating prototype. Inputs are unlabeled decks and pinned Freya signal rows."""
from collections import Counter
from functools import lru_cache
import gzip, json, random, re

TRIALS = 768
SEED = 76041
# Limited to spells with simple search requirements. Value = valid types, goes on top.
TUTORS = {
    'Demonic Tutor': ('', False), 'Grim Tutor': ('', False),
    'Diabolic Tutor': ('', False), "Mastermind's Acquisition": ('', False),
    'Vampiric Tutor': ('', True), 'Imperial Seal': ('', True),
    'Enlightened Tutor': ('Artifact Enchantment', True),
    'Worldly Tutor': ('Creature', True), 'Sylvan Tutor': ('Creature', True),
    'Idyllic Tutor': ('Enchantment', False), 'Fabricate': ('Artifact', False),
    'Solve the Equation': ('Instant Sorcery', False),
    'Mystical Tutor': ('Instant Sorcery', True),
}
ROCKS = {'Sol Ring','Arcane Signet','Mind Stone','Thought Vessel','Prismatic Lens',
         'Llanowar Elves','Elvish Mystic','Fyndhorn Elves','Birds of Paradise',
         'Fellwar Stone','Ornithopter of Paradise','Coldsteel Heart'}
DRAW = {'Night\'s Whisper':2,'Sign in Blood':2,'Divination':2,'Harmonize':3,
        'Concentrate':3,'Read the Bones':2,'Ambition\'s Cost':3,'Ancient Craving':3}

def oracle(path):
    cards = {}
    with gzip.open(path) as fh:
        for line in fh:
            r = json.loads(line)
            face = r.get('card_faces',[r])[0]
            if r.get('layout') in {'art_series','token','double_faced_token','emblem'}:
                continue
            cards[r['name']] = (face.get('type_line',''), face.get('mana_cost',''),
                                ''.join(r.get('produced_mana',[])),
                                face.get('oracle_text','').lower(),
                                ''.join(r.get('color_identity',[])),
                                face.get('power') is not None and face.get('toughness') is not None)
            if face.get('name') and face['name'] != r['name']:
                cards.setdefault(face['name'], cards[r['name']])
    return cards

@lru_cache(maxsize=50000)
def pay(pool, cost):
    """Spend restricted sources first. Reject costs we cannot model."""
    if not re.fullmatch(r'(?:\{(?:\d+|[WUBRGC])\})+',cost):
        return None
    need = re.findall('[WUBRGC]',cost)
    generic = sum(map(int,re.findall(r'\d+',cost)))
    if len(pool) < generic + len(need):
        return None
    if not need:
        return pool[generic:]
    for i,source in enumerate(pool):
        if need[0] in source:
            left = pay(pool[:i]+pool[i+1:],cost.replace('{'+need[0]+'}', '',1) or '{0}')
            if left is not None:
                return left
    return None


# Extra spell casts after a specific permanent. Kicker included when required.
FOLLOWUPS = {
    'Chain of Smog': {'Witherbloom Apprentice', 'Professor Onyx', 'Ral, Storm Conduit'},
    'Demonic Consultation': {'Jace, Wielder of Mysteries'},
    'Maddening Cacophony': {'Bruvac the Grandiloquent'},
    'Rite of Replication': {'Biovisionary'},
    "Chandra's Ignition": {'Blightsteel Colossus'},
    'Fraying Omnipotence': {'Wound Reflection'},
}
KICKED = {'Maddening Cacophony': '{4}{U}{U}', 'Rite of Replication': '{7}{U}{U}'}
ORACLE = "Thassa's Oracle"
LAND_TYPES = {'plains', 'island', 'swamp', 'mountain', 'forest'}
BASIC_FETCH = {'Evolving Wilds', 'Terramorphic Expanse', 'Prismatic Vista', 'Fabled Passage'}
TUTORS.update({'Personal Tutor': ('Sorcery', True), 'Cruel Tutor': ('', True),
               'Dark Petition': ('', False)})
# Only simple fixed costs can be paid. No variable, hybrid, suspend or alternate costs.
FIXED = re.compile(r'(?:\{(?:\d+|[WUBRGC])\})+')
DRAW.update({'Inspiration':2, 'Weave Fate':2,
             'Glimmer of Genius':2, 'Quick Study':2})


def plans(pairs, cards, singleton):
    staged, simultaneous, follow = [], {}, {}
    for pair in pairs:
        if len(pair) != 2 or pair[0] == pair[1]:
            continue
        if not all(FIXED.fullmatch(cards[n][1]) for n in pair):
            continue
        if ORACLE in pair:
            other = next(n for n in pair if n != ORACLE)
            if other in ('Demonic Consultation', 'Leveler') or (other == 'Tainted Pact' and singleton):
                simultaneous[other] = cards[ORACLE][1] + cards[other][1]
            continue
        if all(re.search(r'\b(Creature|Artifact|Enchantment|Planeswalker)\b', cards[n][0]) for n in pair):
            staged.append(pair)
        else:
            for spell, permanent in (pair, pair[::-1]):
                if permanent in FOLLOWUPS.get(spell, ()):
                    follow.setdefault(spell, set()).add(permanent)
                    staged.append(pair)
    return staged, simultaneous, follow


def evidence(names, cmd, cards):
    # Trigger/support pairs. Each matching support card counts at most once.
    themes = {
        'tokens': (r'whenever [^.\n]*token|tokens? you control|populate', r'create[s]? [^.\n]*token'),
        'sacrifice': (r'whenever [^.\n]*(?:dies|sacrifice)', r'sacrifice (?:a|another) (?:creature|permanent|artifact)'),
        'lifegain': (r'whenever you gain life', r'you gain (?:\d+|x|that much) life|lifelink'),
        'landfall': (r'whenever a land enters|landfall', r'additional land|search your library for [^.\n]*land'),
        'counters': (r'\+1/\+1 counters?', r'put [^.\n]*\+1/\+1 counter|proliferate'),
        'attacks': (r'whenever [^.\n]*attack', r'double strike|additional combat|creatures you control get'),
    }
    leader = '\n'.join(cards[c][3] for c in sorted(cmd))
    tags = [k for k,(trigger,_) in themes.items() if re.search(trigger, leader)]
    spells = bool(re.search(r'whenever you (?:cast|copy)[^.\n]*(?:instant|sorcery|noncreature)', leader))
    if spells:
        tags.append('spells')
    counts = Counter()
    patterns = {
        'counterspells': r'counter target .{0,20}spell',
        'spotRemoval': r'(?:destroy|exile) target (?:non\w+ )?(?:creature|artifact|enchantment|permanent|planeswalker)',
        'sweepers': r'(?:destroy|exile) all (?:non\w+ )?(?:creatures|artifacts|permanents|enchantments)',
        'denial': r"opponents? (?:can’t|can't|cannot)|players (?:can’t|can't|cannot)",
        'combatPayoffs': r'additional combat|creatures you control (?:get \+|gain [^.\n]*(?:double strike|trample|infect))',
        'engines': r'(?:whenever|at the beginning)[^.\n]*(?:draw (?:a|\w+) cards?|draws? you a card)',
        'closers': r'you win the game|each opponent loses (?:x|\d+|life)|damage to each opponent',
    }
    for n in names:
        typ,_,_,text = cards[n][:4]
        counts['bodies'] += int('Creature' in typ or bool(re.search(r'create[s]? [^.\n]*creature token',text)))
        for key, pat in patterns.items():
            counts[key] += int(bool(re.search(pat,text)))
        if n not in cmd and (any(re.search(themes[k][1],text) for k in tags if k != 'spells')
                             or (spells and ('Instant' in typ or 'Sorcery' in typ))):
            counts['support'] += 1
    combat = min(1, counts['bodies']/24, counts['combatPayoffs']/4)
    control = min(1, counts['engines']/5, counts['closers']/3)
    return dict(counts, themes=tags, support=counts['support'], combat=combat, control=control)


def land_info(text):
    if 'pay 2 life' in text or 'two or more opponents' in text:
        return 'ready'
    if 'enters tapped' not in text and 'enters the battlefield tapped' not in text:
        return 'ready'
    if 'two or fewer other lands' in text:
        return 'fast'
    if 'two or more other lands' in text:
        return 'slow'
    if 'unless you control a ' in text:
        return frozenset(text.replace('.', '').split()) & LAND_TYPES
    return 'tapped'


def is_ready(rule, count, types):
    return (rule == 'ready' or (rule == 'fast' and count <= 2)
            or (rule == 'slow' and count >= 2) or (isinstance(rule,frozenset) and bool(rule & types)))


def simulate(deck, cards, lines, trials=TRIALS):
    if type(trials) is not int or not 1 <= trials <= 10000:
        raise ValueError('expected 1–10000 trials')
    rows = deck['cards']
    if any(type(c['quantity']) != int or not 1 <= c['quantity'] <= 100 for c in rows):
        raise ValueError('invalid quantity')
    names = [c['name'] for c in rows for _ in range(c['quantity'])]
    cmd = {c['name'] for c in rows if c['commander']}
    if len(names)!=100 or len(cmd) not in (1,2) or any(names.count(n)!=1 for n in cmd):
        raise ValueError('expected 100 cards and one or two commanders')
    unique = set(names)
    if unique - cards.keys():
        raise ValueError('missing Oracle cards')
    pairs = sorted({tuple(sorted(l['cards'])) for l in lines if set(l['cards']) <= unique})
    staged, simultaneous, follow = plans(pairs,cards,len(unique)==100)
    active = staged + [(ORACLE,n) for n in simultaneous]
    goals = {n for pair in active for n in pair}
    lands, ramp, costs, targets, types, fetch = {}, {}, {}, {}, {}, {}
    identity = set(''.join(cards[c][4] if len(cards[c])>4 else 'WUBRG' for c in cmd))
    for n in sorted(unique):
        typ,cost,colors,text = cards[n][:4]
        costs[n] = KICKED.get(n,cost)
        if "commander's color identity" in text:
            colors = ''.join(sorted(identity))
        if 'Land' in typ.split():
            match = re.search(r'search your library for an? ([a-z]+) or ([a-z]+) card', text)
            if n in BASIC_FETCH:
                fetch[n] = {'basic'}
            elif match and set(match.groups()) <= LAND_TYPES and text.startswith('{t}, pay 1 life'):
                fetch[n] = set(match.groups())
            elif colors and not re.search(r'sacrifice (?:two lands|a creature)|return a land you control',text):
                lands[n] = (colors,land_info(text))
                types[n] = set(typ.lower().split()) & (LAND_TYPES | {'basic'})
        if colors and (n in ROCKS or (n.startswith('Talisman of ') and 'Artifact' in typ and 'add' in text)):
            ramp[n] = ('C' if n=='Prismatic Lens' else colors, 'Creature' in typ or n=='Coldsteel Heart')
        if n in TUTORS and FIXED.fullmatch(cost):
            valid = set(TUTORS[n][0].split())
            targets[n] = {g for g in goals-cmd if not valid or valid & set(cards[g][0].split())}
    options = {n:sorted(g for g,t in types.items() if t & valid and g not in cmd) for n,valid in fetch.items()}
    goals_by_card = {g: {n for p in active if g in p for n in p if n!=g} for g in goals}

    def slot(n):
        if n in lands or n in ramp or n in DRAW or n in fetch:
            return (0,n)
        if n in TUTORS:
            return (1,n)
        return (2 if n in goals else 3,n)

    library = sorted((n for n in names if n not in cmd),key=slot)
    rng = random.Random(SEED)
    shuffles = random.Random(SEED+1)
    setup = Counter()
    accelerated = 0
    if active:
        accelerated = simulate(deck,cards,[],trials)['mana4'] * trials
    for _ in range(trials):
        pile = library.copy()
        rng.shuffle(pile)
        hand = sorted(cmd & goals) + [pile.pop() for _ in range(7)]
        sources, board, land_types = [], set(), set()
        land_count = 0
        ready = False
        for turn in range(1,11 if active else 5):
            if not pile:
                break
            hand.append(pile.pop())
            pool = sources.copy()
            for land in hand:
                if land not in lands and land not in fetch:
                    continue
                if land in fetch:
                    available = [g for g in options[land] if g in pile]
                    if not available:
                        continue
                    need = set(''.join(costs[n] for n in hand if n in goals or n in ramp or n in targets)) & set('WUBRG')
                    missing = (need or identity) - set(''.join(pool))
                    def priority(g):
                        color, rule = lands[g]
                        return (len(missing.intersection(color)),is_ready(rule,land_count,land_types),len(color))
                    target = max(available,key=priority)
                    pile.remove(target)
                    shuffles.shuffle(pile)
                else:
                    target = land
                hand.remove(land)
                color,rule = lands[target]
                enters_tapped = land in ('Terramorphic Expanse','Evolving Wilds') or (land=='Fabled Passage' and land_count<3)
                if not enters_tapped and is_ready(rule,land_count,land_types):
                    pool.append(color)
                land_count += 1
                sources.append(color)
                land_types.update(types[target])
                break
            pool = tuple(sorted(pool,key=len))
            if turn==4 and not active:
                accelerated += len(pool)>=5
                break
            while True:
                action = None
                for n in hand:
                    if n == ORACLE or (n in simultaneous and goals_by_card[n] == {ORACLE}):
                        continue
                    if n in follow and not follow[n].intersection(board):
                        continue
                    if n in goals:
                        op = 'piece'
                    elif n in ramp:
                        op = 'ramp'
                    elif targets.get(n) and targets[n]-board-set(hand):
                        op = 'tutor'
                    elif n in DRAW:
                        op = 'draw'
                    else:
                        continue
                    left = pay(pool,costs[n])
                    if left is not None:
                        action = (op,n,left)
                        break
                if ORACLE in hand and any(n in hand and pay(pool,cost) is not None for n,cost in simultaneous.items()):
                    ready = True
                    break
                if action is None:
                    break
                op,n,pool = action
                hand.remove(n)
                if op=='piece':
                    board.add(n)
                    if goals_by_card[n] & board:
                        ready = True
                        break
                elif op=='ramp':
                    color,tapped = ramp[n]
                    additions = [color]*(2 if n=='Sol Ring' else 1)
                    sources.extend(additions)
                    if not tapped:
                        pool = tuple(sorted(pool+tuple(additions),key=len))
                elif op=='draw':
                    hand.extend(pile.pop() for _ in range(min(len(pile),DRAW[n])))
                else:
                    choices = targets[n]-board-set(hand)
                    available = board | set(hand)
                    key = lambda g: (not bool(goals_by_card[g] & available),-len(goals_by_card[g]),g)
                    found = min(choices,key=key)
                    if found not in pile:
                        continue
                    pile.remove(found)
                    shuffles.shuffle(pile)
                    if TUTORS[n][1]:
                        pile.append(found)
                    else:
                        hand.append(found)
            if ready:
                setup[turn] += 1
                break
    def by(t):
        return sum(v for k,v in setup.items() if k<=t)/trials
    # Only retain indices into the sorted unique names, independent of input order.
    indexes = {name:i for i,name in enumerate(sorted(unique))}
    examples = sorted(sorted(indexes[n] for n in pair) for pair in active)[:3]
    return dict(**evidence(names,cmd,cards), lines=len(pairs),modeled=len(active),pairIndices=examples,
                eligibleTutors=sum(bool(v) for v in targets.values()),fetches=sum(bool(v) for v in options.values()),
                mana4=accelerated/trials,by3=by(3),by5=by(5),by8=by(8),by10=by(10),
                earliestSample=min(setup,default=None),trials=trials,
                medianTurn=next((t for t in range(1,11) if by(t)>=.5),None))


def score(base, sim):
    votes = {s['Name']:s['TierVote'] for s in base['signals']}
    if len(votes)!=6 or sum(votes.values())!=base['score'] or any(type(v) is not int or v not in range(1,6) for v in votes.values()):
        raise ValueError('expected six Freya signals')
    disruption = votes.pop('Interaction Package')
    structural = 3.5*(sum(votes.values())-5)
    access = min(1, 2*sim['by5']+sim['by8']+.5*sim['by10']) if sim['modeled'] else 0
    synergy = 5*min(1,sim['support']/12)
    strategy = 5*max(sim['combat'],sim['control'])
    return dict(power=round(structural+10*sim['mana4']+10*access+synergy+strategy,3),
                static=structural,interaction=disruption,commanderBonus=round(synergy,3),
                strategyBonus=round(strategy,3),accessBonus=round(10*access,3),**sim)


def explanation(base, result):
    votes = {s['Name']:s['TierVote'] for s in base['signals']}
    return dict(
        votes=[votes[k] for k in ('Game Changers','Mana Base Grade','Tutor Density',
                                  'Win-Line Confidence','Avg CMC')],
        mana4=round(100*result['mana4']),
        support=result['support'],
        eligibleTutors=result['eligibleTutors'],
        disruption=[result.get(k,0) for k in ('counterspells','spotRemoval','sweepers','denial')],
        pairs=result['pairIndices'],
        points=[result['static'],round(10*result['mana4'],3),result['accessBonus'],
                result['commanderBonus'],result['strategyBonus']])
