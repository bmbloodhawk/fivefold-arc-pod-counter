"""Build an in-memory Freya worker from a local checkout, preserving the checkout."""
from pathlib import Path
import argparse, json, os, subprocess, tempfile

REVISION = '34fff105ce7b2af2e87f635fd3fb3aed5f434865'

def worker(checkout, go, output):
    base = checkout.resolve() / 'cmd/hexdek-freya'
    with tempfile.TemporaryDirectory() as tmp:
        replacements = {}
        for filename, before, after in [
            ('analysis.go','combosForDeck := allKnownCombos()', 'combosForDeck := staticCombos'),
            ('main.go','func main() {','func cliMain() {'),
            ('deckprofile.go','\tcomputeOpeningHandSim(dp, report, oracle)','\t// Simulated in model.py.'),
        ]:
            src = (base/filename).read_text(encoding='utf8')
            if src.count(before)!=1:
                raise ValueError('Unexpected Freya source, expected '+REVISION)
            src = src.replace(before, after)
            if filename=='main.go':
                for name in ['parseDeckList','parseDeckListWithQuantities']:
                    start = src.index('\tf, err := os.Open(path)',src.index('func '+name+'('))
                    end = src.index('defer f.Close()',start)+len('defer f.Close()')
                    src = src[:start]+'\tf := strings.NewReader(currentDeck)'+src[end:]
                src += Path(__file__).with_name('freya.go.txt').read_text(encoding='utf-8-sig')
            overlay = Path(tmp)/filename
            overlay.write_text(src,encoding='utf8')
            replacements[str(base/filename)] = str(overlay)
        manifest = Path(tmp)/'overlay.json'
        manifest.write_text(json.dumps({'Replace':replacements}),encoding='utf8')
        env = dict(os.environ, GOPROXY='off', GOTOOLCHAIN='local', CGO_ENABLED='0', GOENV='off')
        subprocess.run([go,'build','-mod=readonly','-overlay',str(manifest),'-o',str(output.resolve()),
                        './cmd/hexdek-freya'],cwd=checkout,env=env,check=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkout',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--go',default='go')
    args=parser.parse_args()
    worker(args.checkout,args.go,args.output)
