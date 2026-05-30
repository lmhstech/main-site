export async function onRequest(context) {
  const slug = context.params.slug;
  const url = new URL(context.request.url);
  url.pathname = '/event.html';
  const req = new Request(url.toString(), context.request);
  return context.env.ASSETS.fetch(req);
}
