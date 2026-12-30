import { db } from '@/lib/db';
import { configured } from '@/lib/slack/service';
import { SlackSetup } from './slack-setup';

export async function SlackReports({ project, status }: { project: string; status: unknown }) {
  if (!configured()) return null;
  const [row] = await db()`select id, team_name, channel_name, currency, threshold, delivery_status
    from private.slack_reports where organization_id = ${project}`;
  return <SlackSetup key={project} project={project} status={typeof status === 'string' ? status : ''}
    installation={row && {
      id: row.id, teamName: row.teamName, channelName: row.channelName,
      currency: row.currency, threshold: row.threshold, deliveryStatus: row.deliveryStatus,
    }} />;
}
