// The web live runner's token server (src/test/live/web.ts) answers only the test web server's
// origins: desktop only, since the runner is a Node script.
import * as assert from 'assert';
import { allowedOrigin } from '../live/web';

suite('Live web runner: the token server’s origins', () => {
  test('the workbench and its web worker extension host (a subdomain of localhost) on the test web port', () => {
    assert.ok(allowedOrigin('http://localhost:3000'));
    assert.ok(allowedOrigin('http://1f2e3d4c-aaaa-bbbb-cccc-0123456789ab.localhost:3000'));
  });

  test('nothing else: another port, host or scheme, a look-alike, or no origin', () => {
    for (const origin of [undefined, 'null', 'http://localhost:3001', 'http://127.0.0.1:3000', 'https://localhost:3000', 'http://localhost:3000.evil.example', 'http://evil.example/localhost:3000', 'http://a.b.localhost:3000']) {
      assert.ok(!allowedOrigin(origin), String(origin));
    }
  });
});
