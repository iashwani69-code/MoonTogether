export function onRequest({request,env}) {
  if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405})
  const ready = new URL(request.url).origin === env.PAGES_ORIGIN && !!env.ROOMS
  return new Response(null,{status:ready ? 204 : 503,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}})
}
