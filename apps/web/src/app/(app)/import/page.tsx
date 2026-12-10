'use client';

import { ImportWizard } from '@/components/import/ImportWizard';
import { PageHeader } from '@/components/ui/PageHeader';

export default function ImportPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title="Import"
        description="Bring in your Scrum spreadsheet, or generate sprints from a spec with AI. Tasks land in the active project's sprints and epics."
      />
      <div className="flex-1 px-4 py-6 sm:px-6">
        <ImportWizard />
      </div>
    </div>
  );
}
