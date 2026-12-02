import 'server-only';
import { lookup } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent } from 'undici';

function publicAddress(address: string): boolean {
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || (ip as ipaddr.IPv6).match(ipaddr.IPv6.parse('2000::'), 3));
}

/** A dispatcher for customer-supplied instances that only opens sockets to public unicast addresses, including after a reconnect. */
export function publicDispatcher(label: string): Agent {
  const publicLookup: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, records) => {
      if (error) return callback(error, []);
      if (!records.length || records.some(record => !publicAddress(record.address))) {
        return callback(new Error(`${label} must use a public network address.`), []);
      }
      const [first] = records;
      if (options.all) callback(null, records);
      else callback(null, first!.address, first!.family);
    });
  };
  return new Agent({ connect: { lookup: publicLookup }, maxResponseSize: 16 * 1024 * 1024 });
}

/** Node skips the resolver for literal addresses, so hosted instances need a DNS domain. */
export function hasPublicDnsName(url: URL): boolean {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  return hostname.includes('.') && !hostname.endsWith('.') && !isIP(hostname);
}
