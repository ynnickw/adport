import 'server-only';
import { lookup } from 'node:dns';
import type { LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';

function publicAddress(address: string): boolean {
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || (ip as ipaddr.IPv6).match(ipaddr.IPv6.parse('2000::'), 3));
}

// Validate the records used to open the socket, including after a reconnect.
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, records) => {
    if (error) return callback(error, []);
    if (!records.length || records.some(record => !publicAddress(record.address))) {
      return callback(new Error('The site must use a public network address.'), []);
    }
    const [first] = records;
    if (options.all) callback(null, records);
    else callback(null, first!.address, first!.family);
  });
};
