'use client';

import { useActiveWorkspaceId } from '@/hooks/useActiveWorkspace';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/auth.store';
import { useProjectStore } from '@/store/project.store';
import { getMyWorkspace, hydrateTeam } from '@/lib/api/workspaces';
import { uploadWorkbook, updateMapping, getPreview, commitImport, generateSprintPlan } from '@/lib/api/import';
import type { UploadResponse, PreviewResponse, CommitResponse } from '@/lib/api/import';
import { Step1Upload } from './Step1Upload';
import { Step2Mapping } from './Step2Mapping';
import { Step3Preview } from './Step3Preview';
import { Step4Commit } from './Step4Commit';
import { AiGenerate } from './AiGenerate';

type Step = 1 | 2 | 3 | 4;
type Mode = 'sheet' | 'ai';

const STEPS = [
  { n: 1, label: 'Upload' },
  { n: 2, label: 'Mapping' },
  { n: 3, label: 'Preview' },
  { n: 4, label: 'Done' },
];

// AI plans have no column mapping
const AI_STEPS = [
  { n: 1, label: 'Describe' },
  { n: 3, label: 'Review' },
  { n: 4, label: 'Done' },
];

export function ImportWizard() {
  const queryClient = useQueryClient();
  const accessToken = useAuthStore((s) => s.accessToken);
  const storedWorkspaceId = useActiveWorkspaceId();
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const setActiveProject = useProjectStore((s) => s.setActiveProject);
  const [step, setStep] = useState<Step>(1);
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<UploadResponse | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [commit, setCommit] = useState<CommitResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('sheet');
  const [aiFile, setAiFile] = useState<File | null>(null);
  const [aiContext, setAiContext] = useState('');
  const [aiImportId, setAiImportId] = useState<string | null>(null);

  const { data: workspace } = useQuery({
    // The selected team, not the legacy "first workspace": users in several
    // workspaces must import into the one they're working in.
    queryKey: ['workspace', 'import', storedWorkspaceId ?? 'mine'],
    queryFn: () => (storedWorkspaceId ? hydrateTeam(storedWorkspaceId) : getMyWorkspace()),
    enabled: !!accessToken,
    staleTime: 60_000,
  });

  const workspaceId = storedWorkspaceId ?? workspace?.id ?? '';

  const targetProject =
    workspace?.projects?.find((p) => p.id === activeProjectId) ??
    workspace?.projects?.[0] ??
    null;

  const clearError = () => setError(null);

  // Only a project inside this workspace; a stale selection from another team is ignored
  const resolveProjectId = (): string | null => targetProject?.id ?? null;

  const requireWorkspaceId = (): string => {
    const id = workspaceId || workspace?.id;
    if (!id) throw new Error('Workspace is still loading — wait a moment and try again.');
    return id;
  };

  // Step 1 → upload + parse
  const uploadMutation = useMutation({
    mutationFn: (f: File) => uploadWorkbook(f, requireWorkspaceId()),
    onSuccess: (data) => { setUpload(data); setStep(2); clearError(); },
    onError: (e: Error) => setError(e.message),
  });

  // Step 1 (AI) → generate plan + fetch preview
  const generateMutation = useMutation({
    mutationFn: async (input: { file: File | null; context: string }) => {
      const projectId = resolveProjectId();
      if (!projectId) throw new Error('Create or select a project first.');
      const wsId = requireWorkspaceId();
      const generated = await generateSprintPlan({ workspaceId: wsId, projectId, ...input });
      setAiImportId(generated.importId);
      return getPreview(generated.importId, wsId);
    },
    onSuccess: (data) => { setPreview(data); setStep(3); clearError(); },
    onError: (e: Error) => setError(e.message),
  });

  const importId = mode === 'ai' ? aiImportId : upload?.importId ?? null;

  // Step 2 → update mapping + fetch preview
  const mappingMutation = useMutation({
    mutationFn: async (columnMap: Record<string, string>) => {
      const wsId = requireWorkspaceId();
      await updateMapping(upload!.importId, wsId, columnMap);
      return getPreview(upload!.importId, wsId);
    },
    onSuccess: (data) => { setPreview(data); setStep(3); clearError(); },
    onError: (e: Error) => setError(e.message),
  });

  // Step 3 → commit
  const commitMutation = useMutation({
    mutationFn: (newProjectName?: string) => {
      if (!importId) throw new Error('Nothing to import yet.');
      // AI plans are pinned to the project they were generated for
      const pinnedProjectId = preview?.import.stats?.projectId;
      if (mode === 'ai' && pinnedProjectId) {
        return commitImport(importId, requireWorkspaceId(), {
          createSprints: true,
          createEpics: true,
          projectId: pinnedProjectId,
        });
      }
      if (newProjectName) {
        return commitImport(importId, requireWorkspaceId(), {
          createSprints: true,
          createEpics: true,
          newProjectName,
        });
      }
      const projectId = resolveProjectId();
      if (!projectId) {
        throw new Error('Create or select a project before importing.');
      }
      return commitImport(importId, requireWorkspaceId(), {
        createSprints: true,
        createEpics: true,
        projectId,
      });
    },
    onSuccess: async (data) => {
      const projectId = data.projectId ?? resolveProjectId();
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
      if (projectId) {
        await queryClient.invalidateQueries({ queryKey: ['project-overview', projectId] });
        await queryClient.invalidateQueries({ queryKey: ['backlog', projectId] });
      }
      const refreshed = await queryClient.fetchQuery({
        queryKey: ['workspace', 'import', storedWorkspaceId ?? 'mine'],
        queryFn: () => (storedWorkspaceId ? hydrateTeam(storedWorkspaceId) : getMyWorkspace()),
      });
      const proj =
        refreshed.projects?.find((p) => p.id === (projectId ?? activeProjectId)) ??
        refreshed.projects?.[0];
      if (proj) setActiveProject(proj);
      setCommit(data);
      setStep(4);
      clearError();
    },
    onError: (e: Error) => setError(e.message),
  });

  const reset = () => {
    setStep(1); setFile(null); setUpload(null); setPreview(null); setCommit(null); clearError();
    setAiFile(null); setAiContext(''); setAiImportId(null);
  };

  const steps = mode === 'ai' ? AI_STEPS : STEPS;
  const aiProject =
    mode === 'ai' && preview?.import.stats?.projectId
      ? workspace?.projects?.find((p) => p.id === preview.import.stats?.projectId) ?? null
      : null;

  return (
    <div className="mx-auto max-w-2xl">
      {/* Step indicator */}
      <div className="mb-8 flex items-center justify-center gap-0">
        {steps.map((s, i) => (
          <div key={s.n} className="flex items-center">
            <div className="flex flex-col items-center">
              <div
                className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold transition ${
                  step > s.n
                    ? 'bg-indigo-600 text-white'
                    : step === s.n
                    ? 'border-2 border-indigo-600 text-indigo-600'
                    : 'bg-slate-100 text-slate-400'
                }`}
              >
                {step > s.n ? '✓' : s.n}
              </div>
              <span className={`mt-1 text-xs ${step === s.n ? 'font-medium text-indigo-600' : 'text-slate-400'}`}>
                {s.label}
              </span>
            </div>
            {i < steps.length - 1 && (
              <div className={`mb-4 h-0.5 w-16 ${step > s.n ? 'bg-indigo-600' : 'bg-slate-200'}`} />
            )}
          </div>
        ))}
      </div>

      {/* Step panels */}
      <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        {step === 1 && (
          <div className="mb-6 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1" role="tablist">
            {(['sheet', 'ai'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                disabled={uploadMutation.isPending || generateMutation.isPending}
                onClick={() => { setMode(m); clearError(); }}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${
                  mode === m ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {m === 'sheet' ? 'Upload sheet' : 'Generate with AI'}
              </button>
            ))}
          </div>
        )}

        {step === 1 && mode === 'sheet' && (
          <Step1Upload
            onUploaded={(f) => { setFile(f); uploadMutation.mutate(f); }}
            loading={uploadMutation.isPending}
            error={error}
          />
        )}

        {step === 1 && mode === 'ai' && (
          <AiGenerate
            project={targetProject}
            file={aiFile}
            onFileChange={setAiFile}
            context={aiContext}
            onContextChange={setAiContext}
            onGenerate={(input) => generateMutation.mutate(input)}
            loading={generateMutation.isPending}
            error={error}
          />
        )}

        {step === 2 && upload && (
          <Step2Mapping
            upload={upload}
            onConfirm={(map) => mappingMutation.mutate(map)}
            onBack={() => { setStep(1); clearError(); }}
            loading={mappingMutation.isPending}
            error={error}
          />
        )}

        {step === 3 && preview && (
          <Step3Preview
            preview={preview}
            targetProjectName={mode === 'ai' ? aiProject?.name ?? null : targetProject?.name ?? null}
            canCommit={mode === 'ai' ? !!preview.import.stats?.projectId : !!resolveProjectId()}
            aiMode={mode === 'ai'}
            onCommit={(newProjectName) => commitMutation.mutate(newProjectName)}
            onBack={() => { setStep(mode === 'ai' ? 1 : 2); clearError(); }}
            loading={commitMutation.isPending}
            error={error}
          />
        )}

        {step === 4 && commit && (
          <Step4Commit
            result={commit}
            filename={mode === 'ai' ? preview?.import.filename ?? 'AI plan' : file?.name ?? 'workbook'}
            newMembers={mode === 'ai' && commit.createdMembers ? preview?.import.stats?.newMembers ?? [] : []}
            onImportAnother={reset}
          />
        )}
      </div>
    </div>
  );
}
