import { createServer } from 'node:net';
import ports from './disposable-ports.json' with { type: 'json' };

// Prefer ports below the usual ephemeral TCP range: an outgoing image-pull
// connection can claim an ephemeral port between the probe and Docker's bind.
const bases = [...ports.preferredBases, ...ports.legacyBases];
const offsets = [0, 1, 2, 3, 4, 5, 7, 9];

export async function freePort(preferred = 0, host = '127.0.0.1') {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(preferred, host, () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

export async function probeDockerPort(port) {
  // Docker publishes on all interfaces, not only loopback.
  await freePort(port, '0.0.0.0');
  // Some hosts allow wildcard and specific-address listeners to coexist.
  // The local test clients must also be able to reach the new stack.
  await freePort(port, '127.0.0.1');
  for (const host of ['::', '::1']) {
    try {
      await freePort(port, host);
    } catch (error) {
      if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT'].includes(error.code)) throw error;
    }
  }
}

function remapConfig(config, base) {
  return config.replace(/^(port|shadow_port)\s*=\s*553(2[0-9])\s*$/gm, (_, key, number) => key + ' = ' + (base + Number(number) - 20))
    .replace(/^inspector_port\s*=.*$/m, 'inspector_port = ' + (base + 5));
}

export async function startDisposableStack({ config, configure, start, stop, probe = probeDockerPort, report = console.error }) {
  let firstFailure;
  for (const base of bases) {
    try {
      await Promise.all(offsets.map(offset => probe(base + offset)));
    } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
      continue;
    }
    // Always derive from the untouched config, including after a failed start.
    configure(remapConfig(config, base), base);
    try {
      await start();
      return base;
    } catch (error) {
      if (firstFailure) throw error;
      firstFailure = error;
      report(error.message + ' Cleaning up and retrying once on a different port range.');
      // Do not attempt a different configuration until this partial stack is gone.
      await stop();
    }
  }
  throw new Error('No free disposable Supabase port range; existing stacks were left untouched.', { cause: firstFailure });
}
