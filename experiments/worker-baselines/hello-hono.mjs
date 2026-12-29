import { Hono } from 'hono';

const app = new Hono();
app.get('/hello/:name', c => c.json({message: 'Hello ' + c.req.param('name')},
  200, {'content-type': 'application/json; charset=utf-8'}));
export default app;
