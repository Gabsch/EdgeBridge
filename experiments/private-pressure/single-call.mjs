export async function run(env) {
  const reply=await env.APP.fetch('https://app.invalid/single');
  if (reply.status!==200) throw Error('single invocation control failed');
  return reply.json();
}
