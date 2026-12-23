"""Conservative pair filter for https://commanderspellbook.com/ v7.7.3."""
from pathlib import Path
import argparse, gzip, json, re, shutil, subprocess, tempfile



def records(source):
    with gzip.open(source,'rt',encoding='utf8') as f:
        decoder=json.JSONDecoder()
        head=f.read(1048576)
        prefix, data=head.split('"variants": [',1)
        assert json.loads(prefix+'"variants":[] }')['version']=='7.7.3'
        i=0
        while True:
            if len(data)-i<65536:
                data=data[i:]+f.read(1048576)
                i=0
            while data[i] in ' ,\r\n\t':
                i+=1
            if data[i]==']':
                assert data[i:].startswith('], "aliases": [')
                return
            obj,i=decoder.raw_decode(data,i)
            yield obj

OUTCOMES = {'Each opponent loses the game','Win the game','Infinite lifeloss','Infinite damage','Infinite mill'}

def choose(v,names):
    if (v['status'] != 'OK' or v['legalities']['commander'] is not True or v['spoiler'] is not False
        or v['requires'] != [] or len(v['uses']) != 2 or v['notes']
        or (v['easyPrerequisites'] and (v['id'] != '1295-3093' or
            v['easyPrerequisites'] != 'No two cards in library share a name.'))
        or v['notablePrerequisites'] not in ('','You have a way to gain life.')
        or not any(p['feature']['name'] in OUTCOMES for p in v['produces'])):
        return
    pair = []
    for u in v['uses']:
        c = u['card']
        if (u['mustBeCommander'] is not False or u['quantity'] != 1 or u['usedFace'] is not None
            or c['spoiler'] is not False or c['faces'] != 1 or c['oracleId'] not in names
            or any(u[z+'CardState'] for z in ('battlefield','exile','library','graveyard'))
            or not u['zoneLocations'] or not set(u['zoneLocations']) <= {'B','H'}):
            return
        pair.append(names[c['oracleId']])
    if len(set(pair))==2 and re.fullmatch('[0-9]+-[0-9]+',v['id']):
        return tuple(sorted(pair))

def build(oracle,source):
    with gzip.open(oracle,'rt',encoding='utf8') as inp:
        names={c['oracle_id']:c['name'] for c in map(json.loads,inp)
               if c.get('oracle_id') and c.get('legalities',{}).get('commander')=='legal'}
    pairs={}
    for v in records(source):
        pair=choose(v,names)
        if pair:
            pairs[pair]=min(pairs.get(pair,v['id']),v['id'])
    assert pairs.get(('Exquisite Blood','Sanguine Bond'))=='690-3966'
    return [dict(cards=list(pair),id=pairs[pair]) for pair in sorted(pairs)]


def prepare(oracle,spellbook,target,binary):
    lines=build(oracle,spellbook)
    if not any(x['id']=='1295-3093' for x in lines):
        raise ValueError('Missing singleton Oracle pair')
    target.mkdir(exist_ok=False)
    (target/'lines.json').write_text(json.dumps(lines),encoding='utf8')
    shutil.copyfile(oracle,target/'oracle.jsonl.gz')
    with gzip.open(oracle) as src, (target/'oracle-cards.json').open('wb') as dst:
        dst.write(b'[')
        for i,row in enumerate(src):
            if i:
                dst.write(b',')
            keys = ('name','oracle_text','type_line','layout','mana_cost','cmc','power','toughness',
                    'keywords','color_identity','card_faces','prices')
            obj = json.loads(row)
            dst.write(json.dumps({k:obj[k] for k in keys if k in obj}).encode())
        dst.write(b']')
    with tempfile.TemporaryDirectory() as folder:
        variants=Path(folder)/'variants.json'
        with gzip.open(spellbook) as src, variants.open('wb') as dst:
            shutil.copyfileobj(src,dst)
        with (target/'combos.jsonl').open('wb') as dst:
            subprocess.run([binary.resolve(),'--prepare',variants],stdout=dst,check=True)
    print(len(lines),'indexed pairs')

if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('oracle',type=Path)
    parser.add_argument('spellbook',type=Path)
    parser.add_argument('target',type=Path)
    parser.add_argument('binary',type=Path)
    args=parser.parse_args()
    prepare(args.oracle,args.spellbook,args.target,args.binary)
