import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

export async function listen(server, port = 0) {
  const listening = once(server, 'listening');
  server.listen(port, '127.0.0.1');
  await listening;
  return server.address().port;
}

export function close(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

export async function mockProvider(respond, usage = { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 }, modelIds = ["soul", "processor"]) {
  const models = [];
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const call = JSON.parse(Buffer.concat(parts));
      assert.equal(call.stream, true);
      assert.ok(modelIds.includes(call.model));
      assert.equal(req.url, '/' + call.model + '/v1/chat/completions');
      models.push(call.model);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (choices, usage) => res.write('data: ' + JSON.stringify({
        id: 'probe', object: 'chat.completion.chunk', created: 1, model: call.model, choices, usage
      }) + '\n\n');
      const chunks = respond ? [await respond(call)] : ['probe-', call.model];
      for (const content of chunks) {
        send([{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }]);
      }
      send([{ index: 0, delta: {}, finish_reason: 'stop' }]);
      send([], typeof usage === "function" ? usage(call) : usage);
      res.end('data: [DONE]\n\n');
    } catch (error) {
      console.error(error.message);
      res.writeHead(400).end();
    }
  });
  const port = await listen(server);
  return { server, models, origin: `http://127.0.0.1:${port}` };
}
