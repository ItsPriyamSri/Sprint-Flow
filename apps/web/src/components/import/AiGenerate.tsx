'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getProject } from '@/lib/api/projects';

// Web Speech API isn't in TS's DOM lib; only what we use.
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognition(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, SpeechRecognitionCtor | undefined>;
  return w['SpeechRecognition'] ?? w['webkitSpeechRecognition'] ?? null;
}

const MAX_CONTEXT = 8000;
const MAX_FILE_MB = 10;

interface Props {
  project: { id: string; name: string } | null;
  // Owned by the wizard so going back from preview keeps what was typed
  file: File | null;
  onFileChange: (f: File | null) => void;
  context: string;
  onContextChange: (c: string) => void;
  onGenerate: (input: { file: File | null; context: string }) => void;
  loading: boolean;
  error?: string | null;
}

export function AiGenerate({
  project,
  file,
  onFileChange: setFile,
  context,
  onContextChange: setContext,
  onGenerate,
  loading,
  error,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [micSupported, setMicSupported] = useState(false);
  const recRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => {
    setMicSupported(!!speechRecognition());
    return () => recRef.current?.stop();
  }, []);

  const { data: overview, isError: teamError } = useQuery({
    queryKey: ['project-overview', project?.id],
    queryFn: () => getProject(project!.id),
    enabled: !!project,
    staleTime: 60_000,
  });
  const members = overview?.project.members ?? [];

  const pickFile = (f: File | undefined) => {
    setFileError(null);
    if (!f) return;
    if (!/\.(pdf|md|markdown|txt)$/i.test(f.name)) {
      setFileError('Use a .pdf, .md or .txt file.');
      return;
    }
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      setFileError(`File must be under ${MAX_FILE_MB} MB.`);
      return;
    }
    setFile(f);
  };

  const toggleMic = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const SR = speechRecognition();
    if (!SR) return;
    setMicError(null);
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';
    const base = context.trimEnd();
    rec.onresult = (e) => {
      const spoken = Array.from(e.results, (r) => r[0]?.transcript ?? '').join('').trim();
      setContext(`${base}${base && spoken ? '\n' : ''}${spoken}`.slice(0, MAX_CONTEXT));
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        setMicError('Microphone access was blocked. Allow it in your browser, or type instead.');
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        setMicError('Dictation stopped unexpectedly. You can keep typing.');
      }
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    rec.start();
    setListening(true);
  };

  const canGenerate = !!project && !loading && (!!file || context.trim().length >= 20);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-800">Generate sprints with AI</h2>
        <p className="mt-1 text-sm text-slate-500">
          Attach a PRD or feature spec, then tell us what the document doesn't: deadline, who owns what,
          anyone new or away. You'll review the full plan before anything is created.
        </p>
      </div>

      {/* Spec file */}
      <div>
        <label className="mb-1.5 block text-sm font-medium text-slate-700">Spec document</label>
        <div className="flex items-center gap-3 rounded-lg border border-dashed border-slate-300 px-4 py-3">
          {file ? (
            <>
              <span className="truncate text-sm font-medium text-slate-700">{file.name}</span>
              <span className="text-xs text-slate-400">{(file.size / 1024).toFixed(0)} KB</span>
              <button
                type="button"
                disabled={loading}
                className="ml-auto text-xs text-indigo-600 hover:underline disabled:opacity-50"
                onClick={() => { setFile(null); if (fileRef.current) fileRef.current.value = ''; }}
              >
                Remove
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="text-sm font-medium text-indigo-600 hover:underline"
                onClick={() => fileRef.current?.click()}
              >
                Choose file
              </button>
              <span className="text-xs text-slate-400">PDF, Markdown or text, up to {MAX_FILE_MB} MB (optional)</span>
            </>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain"
            className="hidden"
            onChange={(e) => pickFile(e.target.files?.[0])}
          />
        </div>
        {fileError && <p className="mt-1 text-xs text-red-600">{fileError}</p>}
      </div>

      {/* Context */}
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <label htmlFor="ai-context" className="text-sm font-medium text-slate-700">
            Team and timeline
          </label>
          {micSupported && (
            <button
              type="button"
              onClick={toggleMic}
              disabled={loading}
              aria-pressed={listening}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${
                listening
                  ? 'border-red-300 bg-red-50 text-red-700'
                  : 'border-slate-300 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${listening ? 'animate-pulse bg-red-500' : 'bg-slate-400'}`} aria-hidden />
              {listening ? 'Stop dictation' : 'Dictate'}
            </button>
          )}
        </div>
        <textarea
          id="ai-context"
          value={context}
          onChange={(e) => setContext(e.target.value.slice(0, MAX_CONTEXT))}
          rows={6}
          disabled={loading}
          placeholder={
            'e.g. Ship by 15 March. Asha does backend, Ravi does UI. New hire Meera joins for QA from sprint 2. Payments is top priority. Ravi is away the first week of March.'
          }
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-slate-50"
        />
        <div className="mt-1 flex justify-between text-xs text-slate-400">
          <span>
            {micSupported
              ? 'Dictation uses your browser’s speech service. Check the text before generating.'
              : 'Dictation isn’t supported in this browser; type instead.'}
          </span>
          <span>{context.length}/{MAX_CONTEXT}</span>
        </div>
        {micError && <p className="mt-1 text-xs text-red-600">{micError}</p>}
      </div>

      {/* Team the AI already knows about */}
      <div className="rounded-lg bg-slate-50 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          {project ? `Team on ${project.name}` : 'No project selected'}
        </p>
        {members.length > 0 ? (
          <p className="mt-1 text-sm text-slate-600">
            {members.map((m) => `${m.name} (${m.hoursPerDay}h/day)`).join(' · ')}
          </p>
        ) : (
          <p className="mt-1 text-sm text-slate-500">
            {!project ? 'Select a project first.' : teamError ? "Couldn't load the team; you may not have access to this project." : 'Nobody yet.'}
          </p>
        )}
        <p className="mt-1 text-xs text-slate-400">
          The AI already knows these people. Only mention people who aren&apos;t listed; they&apos;ll be added as
          placeholders you can link to accounts later in Admin.
        </p>
      </div>

      {error && <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-600">{error}</div>}

      <button
        type="button"
        onClick={() => onGenerate({ file, context: context.trim() })}
        disabled={!canGenerate}
        className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
      >
        {loading ? (
          <span className="inline-flex items-center gap-2">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
            Reading your spec and planning sprints… this can take up to a minute
          </span>
        ) : (
          'Generate plan →'
        )}
      </button>
      {!file && context.trim().length < 20 && (
        <p className="-mt-3 text-center text-xs text-slate-400">Attach a spec or describe the work to continue.</p>
      )}
    </div>
  );
}
