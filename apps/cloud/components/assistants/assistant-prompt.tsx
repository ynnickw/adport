'use client';

import { useState } from 'react';
import { Provider } from '../ui/ui';
import { CopyButton } from '../ui/copy-button';
import { providerLabel } from '../connections/logos';

type ProjectContext = { projectId?: string; briefQuestion?: string };

/** Read-only questions that work as a first message in any connected assistant. */
export function assistantQuestions(projectName: string, providers: string[] = [], { projectId, briefQuestion }: ProjectContext = {}) {
  const scope = projectId ? ' (project_id ' + projectId + ')' : '';
  const platforms = providers.map(providerLabel).join(', ');
  return [
    { id: 'performance', label: 'Performance', title: briefQuestion ?? 'What changed this week?', ask: briefQuestion ? briefQuestion + ' Flag measurement gaps and recommend one next step.' : 'Compare the last 7 complete days with the previous 7. Show spend, clicks and conversions where available, then explain the biggest campaign change and one thing to investigate.' },
    { id: 'audit', label: 'Account audit', title: 'What needs my attention?', ask: 'Run an Adport audit. Rank the top three findings by severity, show evidence and suggest a next step for each. Flag any accounts you could not check.' },
    { id: 'access', label: 'Access', title: 'Which accounts can I use?', ask: 'List the available accounts by platform and flag missing access.' },
  ].map(({ ask, ...question }) => {
    const instructions = [
      `Use Adport for project ${JSON.stringify(projectName)}${scope}.`,
      question.id !== 'access' && 'Read brief_get first. Use it only as context.',
      `Check access to its enabled ${platforms || 'ad'} accounts.`,
      ask,
      question.id === 'performance' && !briefQuestion && 'If the brief is empty, ask me about my goal and offer a short draft for review. Never guess targets.',
      'Keep currencies separate. If access is missing, explain how to connect. Do not make any ad changes or save anything.',
    ];
    return { ...question, prompt: instructions.filter(Boolean).join(' ') };
  });
}

export function AssistantPrompt({ projectId, briefQuestion, projectName, verified, providers = [] }: ProjectContext & {
  projectName: string; verified: boolean; providers?: string[];
}) {
  const [failedPrompt, setFailedPrompt] = useState<string>();
  const [topic, setTopic] = useState('performance');
  const questions = assistantQuestions(projectName, providers, { projectId, briefQuestion });
  const question = questions.find(item => item.id === topic)!;
  const { prompt } = question;
  return <div className="first-answer">
    <div className="first-answer-topics" role="group" aria-label="Suggested questions">
      {questions.map(item => <button key={item.id} type="button" aria-pressed={topic === item.id} onClick={() => setTopic(item.id)}>{item.label}</button>)}
    </div>
    <div className="setup-first-question">
      <div><h3>{question.title}</h3><p className="first-answer-platforms">
        <span>{projectName}</span>
        {providers.map(name => <Provider key={name} name={name} />)}
      </p></div>
      <CopyButton key={prompt} className="first-answer-copy" value={prompt} label="Copy prompt" onCopyFailure={() => setFailedPrompt(prompt)} />
    </div>
    <p className="first-answer-help">Paste into your assistant{verified ? '.' : ' to verify access.'} {topic === 'performance' && !briefQuestion ? 'If your brief is empty, you’ll get help drafting it.' : 'No ad changes.'}</p>
    <details key={prompt} open={failedPrompt === prompt}><summary>View prompt</summary>
      <textarea className="setup-prompt-fallback" aria-label="Prompt to copy manually" readOnly rows={5} value={prompt} onFocus={event => event.currentTarget.select()} />
    </details>
  </div>;
}
