// Only the production origin can reach this private, authenticated route.
export async function onRequest({request,env}) {
  const url=new URL(request.url), route=url.searchParams.get('room')
  if(!env.PAGES_ORIGIN||url.origin!==env.PAGES_ORIGIN||!env.ROOMS||!/^[a-f0-9]{64}$/.test(route||''))return new Response(null,{status:403,headers:{'Cache-Control':'no-store'}})
  return env.ROOMS.get(env.ROOMS.idFromName(route)).fetch(request)
}
