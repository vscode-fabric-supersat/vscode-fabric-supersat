// The shared parts-as-files code (src/items/parts/), with a spec of a different shape from
// environments': content parts at the top of the item's folder, as dataflows' are, so nothing
// in it is environment-only.
import * as assert from 'assert';
import * as vscode from 'vscode';
import {
  changedFiles,
  contentFiles,
  filesFromDefinition,
  hashParts,
  type ItemFile,
  type PartsSpec,
  undocumentedParts,
  uploadDefinition,
} from '../../items/parts/definition';
import { readItemFiles, writeItemFiles } from '../../items/parts/files';
import { fromBase64, toBase64 } from '../../util/base64';
import { MemFs } from './memFs';

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const file = (path: string, text: string): ItemFile => ({ path, bytes: encode(text) });
const part = (path: string, text: string) => ({ path, payload: toBase64(encode(text)), payloadType: 'InlineBase64' as const });

/** Top-level parts, one documented text file and one JSON file. (Labelled as environments: the spec's kind only names it in messages.) */
const TOP_LEVEL: PartsSpec = {
  kind: 'environment',
  isContent: (path) => !path.includes('/') && /\.(pq|json)$/.test(path),
  isDocumented: (path) => path === 'mashup.pq' || path === 'queryMetadata.json',
  textPart: /\.(pq|json)$/,
};

suite('Parts as files (shared)', () => {
  test('a definition as files: .platform left out, sorted by path; a path that would replace <Name>.yaml is refused', () => {
    const files = filesFromDefinition(TOP_LEVEL, 'Sales', { parts: [part('queryMetadata.json', '{}'), part('.platform', 'x'), part('mashup.pq', 'let')] });
    assert.deepStrictEqual(files.map((f) => f.path), ['mashup.pq', 'queryMetadata.json']);
    assert.throws(() => filesFromDefinition(TOP_LEVEL, 'Sales', { parts: [part('sales.yaml', '')] }), /properties file \(Sales\.yaml\)/);
  });

  test('content, comparing and hashing follow the spec: line endings of text parts do not count', async () => {
    const fabric = [file('mashup.pq', 'let\r\nA = 1\r\n'), file('notes.md', 'mine')];
    const local = [file('mashup.pq', 'let\nA = 1\n'), file('queryMetadata.json', '{}')];
    assert.deepStrictEqual(contentFiles(TOP_LEVEL, fabric).map((f) => f.path), ['mashup.pq']);
    assert.deepStrictEqual(changedFiles(TOP_LEVEL, fabric, local), ['queryMetadata.json']);
    assert.strictEqual(await hashParts(TOP_LEVEL, fabric), await hashParts(TOP_LEVEL, [file('mashup.pq', 'let\nA = 1\n')]));
    const sent = uploadDefinition(TOP_LEVEL, [...fabric, ...local.slice(1)]);
    assert.deepStrictEqual(
      sent.parts.map((p) => [p.path, decode(fromBase64(p.payload))]),
      [['mashup.pq', 'let\nA = 1\n'], ['queryMetadata.json', '{}']],
    );
    assert.deepStrictEqual(undocumentedParts(TOP_LEVEL, { parts: [part('mashup.pq', ''), part('.platform', ''), part('extra.json', '')] }), ['extra.json']);
  });

  suite('files in the item folder', () => {
    const memFs = new MemFs();
    let registration: vscode.Disposable;
    suiteSetup(() => {
      registration = vscode.workspace.registerFileSystemProvider('fss-parts-test', memFs);
    });
    suiteTeardown(() => registration.dispose());

    test('writing deletes content files Fabric no longer has, and keeps <Name>.yaml and the user\'s other files', async () => {
      const root = vscode.Uri.parse('fss-parts-test:/project');
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, '.fabric-supersat'));
      await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(root, '.fabric-supersat', '.gitignore'), encode('*\n'));
      const item = { name: 'Sales', root, folder: vscode.Uri.joinPath(root, 'src', 'Dataflows', 'Sales') };
      await vscode.workspace.fs.createDirectory(item.folder);
      for (const [path, text] of [['Sales.yaml', 'description: ""\n'], ['old.json', '{}'], ['notes.md', 'mine']]) {
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(item.folder, path), encode(text));
      }
      const deleted = await writeItemFiles(TOP_LEVEL, item, [file('mashup.pq', 'let')]);
      assert.deepStrictEqual(deleted, ['old.json']);
      assert.deepStrictEqual((await readItemFiles(item)).map((f) => f.path).sort(), ['mashup.pq', 'notes.md']);
    });
  });
});
