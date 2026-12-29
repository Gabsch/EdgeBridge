const counts = {opened: 0, disposed: 0};
const type = {'content-type': 'application/json; charset=utf-8'};
export const stats = () => new Response(JSON.stringify(counts), {headers: type});

export async function scoped(request, next) {
  const scope = {trace: request.headers.get('x-trace')};
  counts.opened++;
  try {
    if (!scope.trace) return new Response(null, {status: 400});
    return await next(scope);
  } finally {
    counts.disposed++;
  }
}

export async function receipt(request, sku, scope) {
  let order;
  try {
    order = await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) return new Response(null, {status: 400});
    throw error;
  }
  await Promise.resolve();
  const total = order.quantity * order.unitPrice;
  return new Response(JSON.stringify({sku, trace: scope.trace, total}), {headers: type});
}
