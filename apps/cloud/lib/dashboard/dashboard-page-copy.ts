// Shared by real pages and route loading shells so basic page identity does not jump on arrival.
const descriptions: Record<string, string> = {
  Overview: 'Your ad accounts, campaign activity, and next steps.',
  'Ad accounts': 'Choose the ad accounts available to this project and your AI assistants.',
  'Ad platforms': 'Connect your advertising platforms, then manage ad-account access.',
  'Analytics & tracking': 'Manage the analytics and tracking sources available to your assistants.',
  'AI assistants': 'Connect assistants and manage their access to this project.',
  'Alerts & reports': 'Get email alerts when metrics cross a threshold and schedule performance reports for your team.',
  'Project brief': 'Give your assistants the goals, budgets and rules for this project.',
  'Creative library': 'Upload and organize the creative assets in this project.',
  Approvals: 'Review proposed ad changes before they are applied.',
  History: 'Review change previews, provider outcomes, connections and access updates. Read-only queries aren’t logged here.',
  'Campaign report': 'Spend keeps its account currency. Conversion definitions and attribution can differ by platform.',
  Findings: 'Review findings and follow their resolution.',
  Projects: 'Manage projects within your organization.',
  Organization: 'Manage your organization and its members.',
  'Project team': 'Manage who can access this project.',
  Policies: 'Control the safeguards for your AI assistants’ ad changes.',
  'Plan & billing': 'Every plan includes reports and approved ad changes. Account and editor limits are shared across projects.',
  'Developer settings': 'Connect scripts, services, and custom AI integrations.',
  'Account settings': 'Manage your profile, sign-in and privacy preferences.',
};
export function dashboardPageDescription(title: string) { return descriptions[title]; }
