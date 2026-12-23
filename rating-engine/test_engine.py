import http.client
import json
import threading
import unittest
from unittest.mock import Mock, patch

import engine


class EngineTests(unittest.TestCase):
    def setUp(self):
        self.cards = {
            'Pilot // Other': ('Legendary Creature', '{U}', '', '', 'U'),
            'Island': ('Basic Land', '', 'U', '', 'U'),
            'Mountain': ('Basic Land', '', 'R', '', 'R'),
            'Stone': ('Artifact', '{1}', '', '', ''),
        }
        self.names = engine.names_for(self.cards)
        self.text = 'Commander\n1 Pilot\nDeck\n99 Island'

    def parse(self, text):
        return engine.parse(text, self.names, self.cards)

    def test_sections_canonical_names_and_quantities(self):
        original = self.parse(self.text)
        self.assertEqual(original['cards'][0]['name'], 'Pilot // Other')
        self.assertEqual(original, self.parse('Commander\n1 pilot\nDeck\n50 Island\n49 Island'))
        for value, reason in [('1 Pilot\n99 Island','commander'),('Commander\n1 Pilot\nDeck\n1 Island','size'),
                              (self.text.replace('Island','Unknown'),'unknown'),
                              (self.text.replace('Island','Mountain'),'unsupported'),
                              (self.text.replace('Island','Stone'),'unsupported'),
                              (self.text.replace('Pilot','Island'),'unsupported')]:
            with self.assertRaisesRegex(engine.Unrated, reason):
                self.parse(value)

    def test_vehicles_need_legendary_and_printed_power_and_toughness(self):
        for kind in ['Vehicle','Spacecraft']:
            for legendary, box in [(True,True),(True,False),(False,True)]:
                typ = ('Legendary ' if legendary else '') + 'Artifact — ' + kind
                self.cards['Pilot // Other'] = (typ,'{U}','','','U',box)
                if legendary and box:
                    self.assertTrue(self.parse(self.text)['cards'][0]['commander'])
                else:
                    with self.assertRaisesRegex(engine.Unrated, 'unsupported'):
                        self.parse(self.text)

    def local_engine(self):
        worker = Mock()
        names = ['Game Changers','Mana Base Grade','Tutor Density','Win-Line Confidence',
                 'Avg CMC','Interaction Package']
        votes = [4,2,5,3,1,2]
        worker.evaluate.return_value = dict(score=sum(votes),signals=[
            dict(Name=k,TierVote=v) for k,v in reversed(list(zip(names,votes)))])
        with patch.object(engine.model,'oracle',return_value=self.cards):
            data = Mock()
            data.__truediv__ = Mock(return_value=Mock(read_bytes=lambda:b'[]'))
            return engine.Engine(data,worker)

    def test_summary_cache_separates_edits_and_versions(self):
        instance = self.local_engine()
        first = instance.rate(self.text)
        self.assertEqual(first['engine'],'2.1.0')
        self.assertEqual(first['power'],35)
        self.assertEqual(first['explanation'],dict(
            votes=[4,2,5,3,1],mana4=0,support=0,eligibleTutors=0,
            disruption=[0,0,0,0],pairs=[],points=[35,0,0,0,0]))
        self.assertEqual(instance.rate(self.text),first)
        instance.worker.evaluate.assert_called_once()
        instance.rate(self.text.replace('99 Island','98 Island\n1 Stone'))
        with patch.object(engine,'VERSION','2.1.1'):
            self.assertEqual(instance.rate(self.text)['engine'],'2.1.1')
        self.assertEqual(instance.worker.evaluate.call_count,3)
        self.assertNotIn('Island',str(instance.cache))

    def test_reconstructs_names_only_in_fresh_response(self):
        instance = self.local_engine()
        instance.lines = [dict(cards=['Stone','Pilot // Other']),dict(cards=['Island','Stone'])]
        text = 'Commander\n1 pilot\nDeck\n50 Island\n1 Stone\n48 Island'
        response = instance.rate(text)
        self.assertEqual(response['modeled'],1)
        self.assertEqual(response['explanation']['pairs'],[['Pilot // Other','Stone']])
        response['explanation']['pairs'][0].clear()
        response['explanation']['votes'][0] = 'Stone'
        again = instance.rate(text)
        self.assertEqual(again['explanation']['pairs'],[['Pilot // Other','Stone']])
        self.assertEqual(again['explanation']['votes'][0],4)
        for name in ['Pilot','Island','Stone']:
            self.assertNotIn(name,str(instance.cache))
        instance.worker.evaluate.assert_called_once()
        for _ in range(2):
            self.assertEqual(instance.rate('Commander\n1 pilot\nDeck\n1 Stone'),
                             dict(schema=1,reason='size'))

    def test_local_protocol(self):
        server = engine.LocalServer(('127.0.0.1',0),engine.Handler)
        server.auth = b'Bearer sample'
        server.engine = Mock()
        server.engine.rate.return_value = dict(schema=1, reason='size')
        thread = threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        def post(body,token='Bearer sample'):
            c = http.client.HTTPConnection(*server.server_address,timeout=3)
            try:
                c.request('POST','/v1/rate',json.dumps(body),{'Authorization':token,'Content-Type':'application/json'})
                r = c.getresponse()
                return r.status,r.read()
            finally:
                c.close()
        req = dict(schema=1,text='1 Island')
        self.assertEqual(post(req,'Bearer wrong')[0],403)
        for invalid in [dict(req,accountId='test'),dict(req,schema=True),dict(req,text='x'*40000),dict(req,schema=2)]:
            self.assertEqual(post(invalid)[0],400)
        server.engine.rate.assert_not_called()
        self.assertEqual(post(req)[0],200)
        server.engine.rate.side_effect = RuntimeError('Private text')
        self.assertEqual(post(req),(503,b'null'))
