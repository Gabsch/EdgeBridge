import { Hono } from 'hono';
import { scoped, receipt, stats } from './quote.mjs';

const app = new Hono();
app.get('/counts', stats);
app.use('/quote/*', (c, next) => scoped(c.req.raw, scope => {
  c.set('scope', scope);
  return next();
}));
app.use('/quote/*', async (c, next) => {
  await next();
  c.res.headers.set('x-trace', c.get('scope').trace);
});
app.post('/quote/:sku', c => receipt(c.req.raw, c.req.param('sku'), c.get('scope')));
export default app;
