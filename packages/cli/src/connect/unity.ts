import { AdportError, CredentialStore } from '@adport/core';
import { UnityClient, UnityProvider, unityCredentialsFromData, unityEnvironmentData } from '@adport/provider-unity';
import type { ProgramIO } from '../program.js';
import { printLocalConnectionIntro, printLocalConnectionSaved } from './local.js';

export async function connectUnity(input: { io: ProgramIO; fetchImpl?: typeof fetch; store?: CredentialStore }): Promise<void> {
  printLocalConnectionIntro(input.io, 'Unity Ads');
  input.io.out('In the Unity dashboard, open Settings → API management → Service accounts, add a key, and copy the Key ID and Secret key. Copy the Organization core ID from Settings → Organization.');
  input.io.out('Assign the service account Advertise Stats API Viewer for reports, and the Advertise API roles for Apps, Campaigns and Budgets to list campaigns and change status or budgets.');
  input.io.out('This local flow imports UNITY_KEY_ID, UNITY_SECRET_KEY and UNITY_ORGANIZATION_ID from your environment; the secret is never echoed or typed at a prompt.');
  const credentials = unityCredentialsFromData(unityEnvironmentData());
  if (!credentials) throw new AdportError('INVALID_INPUT', 'Set UNITY_KEY_ID, UNITY_SECRET_KEY and UNITY_ORGANIZATION_ID securely in your environment, then run `adport connect unity` again.');
  const client = new UnityClient(credentials, input.fetchImpl);
  const access = await new UnityProvider(client).verifyAccess();
  await (input.store ?? new CredentialStore()).set({ provider: 'unity', source: 'byo', data: {
    key_id: credentials.keyId, secret_key: credentials.secretKey, organization_id: client.organizationId,
  } });
  input.io.out(`Connected Unity organization ${client.organizationId}.`);
  input.io.out(`  Reporting (Advertise Stats API Viewer): ${access.reporting ? 'available' : 'missing role'}`);
  input.io.out(`  Campaign management (Advertise API roles): ${access.campaignManagement ? 'available' : 'missing role or organization not on the unified platform'}`);
  printLocalConnectionSaved(input.io);
}
