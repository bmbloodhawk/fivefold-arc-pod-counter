import unittest

import model


def card(name, quantity=1, commander=False):
    return dict(name=name,quantity=quantity,commander=commander)


class Rating(unittest.TestCase):
    def setUp(self):
        self.cards = {
            'A': ('Creature','{B}','','whenever you gain life, draw a card.','UB'),
            'B': ('Enchantment','{1}{B}','','','B'),
            'Swamp': ('Basic Land - Swamp','','B','', 'B'),
            'Evolving Wilds': ('Land','','','', ''),
            'Mire': ('Land','','','{t}, pay 1 life, sacrifice this land: search your library for a swamp or mountain card, put it onto the battlefield, then shuffle.', ''),
            'Worldly Tutor': ('Instant','{G}','','','G'),
            'Spirit': ('Creature','{1}','','lifelink',''),
            'Removal': ('Instant','{B}','','destroy target creature.','B'),
            model.ORACLE: ('Creature','{U}{U}','','','U'),
            'Tainted Pact': ('Instant','{1}{B}','','','B'),
        }
        self.deck = {'cards':[card('A',1,True),card('B',1,True),card('Swamp',98)]}

    def test_staging_and_input_order(self):
        lines = [{'cards':['B','A']}]
        out = model.simulate(self.deck,self.cards,lines,32)
        self.assertEqual(out['medianTurn'],2)
        self.deck['cards'].pop()
        self.deck['cards'].extend([card('Swamp') for _ in range(98)])
        self.deck['cards'].reverse()
        self.assertEqual(model.simulate(self.deck,self.cards,lines,32),out)
        self.deck['cards'].pop()
        with self.assertRaises(ValueError):
            model.simulate(self.deck,self.cards,lines,32)

    def test_payment_fetch_and_tapped(self):
        self.assertEqual(model.pay(('B','U','UB'),'{U}{U}{B}'),())
        self.assertIsNone(model.pay(('B','U','B'),'{U}{U}{B}'))
        self.assertIsNone(model.pay(('B',),'{X}'))
        self.assertFalse(model.is_ready('fast',3,set()))
        self.assertTrue(model.is_ready('slow',2,set()))
        rule=model.land_info('this land enters tapped unless you control a swamp or a forest.')
        self.assertTrue(model.is_ready(rule,1,{'forest'}))
        for land, turn in [('Mire',2), ('Evolving Wilds',3)]:
            self.deck['cards'][2:] = [card('Swamp',22),card(land,76)]
            out=model.simulate(self.deck,self.cards,[{'cards':['A','B']}],128)
            self.assertEqual(out['fetches'],1)
            self.assertEqual(out['medianTurn'],turn)
        self.deck['cards'][2:]=[card('Mire',98)]
        self.assertEqual(model.simulate(self.deck,self.cards,[],8)['fetches'],0)

    def test_tutor_and_conditional_pair(self):
        lines = [{'cards':['B','A']}]
        self.deck['cards'][1:]=[card('B'),card('Worldly Tutor'),card('Swamp',97)]
        self.assertEqual(model.simulate(self.deck,self.cards,lines,8)['eligibleTutors'],0)
        pact={'cards':[model.ORACLE,'Tainted Pact']}
        self.deck['cards'][1:]=[card(model.ORACLE),card('Tainted Pact'),card('Swamp',97)]
        out=model.simulate(self.deck,self.cards,[pact],16)
        self.assertEqual(out['modeled'],0)
        self.assertEqual(out['pairIndices'],[])
        self.assertEqual(out['lines'],1)
        self.assertEqual(model.plans([tuple(pact['cards'])],self.cards,True)[1],{'Tainted Pact':'{U}{U}{1}{B}'})

    def test_goal_support_and_separate_interaction(self):
        self.deck['cards'][2:]=[card('Spirit',6),card('Removal'),card('Swamp',91)]
        sim=model.simulate(self.deck,self.cards,[],16)
        self.assertEqual(sim['support'],6)
        self.assertEqual(sim['spotRemoval'],1)
        def points(v):
            signals=[dict(Name=str(i),TierVote=3) for i in range(5)]
            signals.append(dict(Name='Interaction Package',TierVote=v))
            return model.score(dict(signals=signals,score=15+v),sim)
        self.assertEqual(points(1)['power'],points(5)['power'])
        self.assertEqual(points(5)['interaction'],5)
        self.assertEqual(points(5)['commanderBonus'],2.5)
        self.assertEqual(points(5)['accessBonus'],0)

    def test_finish_evidence_needs_support(self):
        self.cards['Banner']=('Artifact','{3}','','creatures you control get +2/+2.','')
        self.cards['Drain']=('Artifact','{3}','','each opponent loses 2 life.','')
        bare=model.evidence(['Banner','Drain'],set(),self.cards)
        self.assertEqual((bare['combat'],bare['control']),(0,0))
        ready=model.evidence(['A','Banner','Drain'],{'A'},self.cards)
        self.assertGreater(min(ready['combat'],ready['control']),0)

    def test_explanation_uses_only_sorted_supported_lines(self):
        self.cards['Demonic Consultation']=('Instant','{B}','','','B')
        self.deck['cards'][2:]=[card('Spirit'),card('Demonic Consultation'),
                                card(model.ORACLE),card('Removal'),card('Swamp',94)]
        pairs=[('B','Spirit'),('A','Removal'),('B','A'),('Spirit','A'),
               (model.ORACLE,'Demonic Consultation'),('A','B')]
        sim=model.simulate(self.deck,self.cards,[dict(cards=p) for p in pairs],16)
        self.assertEqual(sim['modeled'],4)
        names=sorted(c['name'] for c in self.deck['cards'])
        self.assertEqual([[names[i],names[j]] for i,j in sim['pairIndices']],
                         [['A','B'],['A','Spirit'],['B','Spirit']])
        votes=['Avg CMC','Mana Base Grade','Tutor Density','Win-Line Confidence',
               'Game Changers','Interaction Package']
        base=dict(score=18,signals=[dict(Name=n,TierVote=3) for n in votes])
        sim.update(mana4=1/3,support=7,combat=0.125,control=0.25,by5=0,by8=.125,by10=.25,
                   counterspells=2,sweepers=3,denial=4)
        result=model.score(base,sim)
        why=model.explanation(base,result)
        self.assertEqual(why['mana4'],33)
        self.assertEqual(why['disruption'],[2,1,3,4])
        self.assertEqual(why['points'],[35,3.333,2.5,2.917,1.25])
        self.assertEqual(result['power'],45)
