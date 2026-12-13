import { isIP } from 'node:net';

const normalizeIp = value => String(value||'').trim().toLowerCase().replace(/^::ffff:/,'');

export function resolveClientIp(remoteAddress, forwardedFor, trustedProxyIps='') {
  const remote=normalizeIp(remoteAddress||'unknown');
  const trusted=new Set(String(trustedProxyIps).split(',').map(normalizeIp).filter(value=>isIP(value)));
  if(trusted.has(remote)&&typeof forwardedFor==='string'){
    const candidates=forwardedFor.split(',').map(normalizeIp);
    const client=candidates.at(-1);
    if(client&&isIP(client))return client;
  }
  return remote;
}
