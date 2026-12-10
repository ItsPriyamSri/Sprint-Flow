'use client';

import { useAuthStore } from '@/store/auth.store';
import { Board } from '@/components/board/Board';
import { PageHeader, PageMessage } from '@/components/ui/PageHeader';

export default function FlowViewPage() {
  const boardId = useAuthStore((s) => s.defaultBoardId);

  if (!boardId) {
    return <PageMessage>No board found. Set up a workspace board first.</PageMessage>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PageHeader
        title="Flow view"
        description="Kanban by status. Moving a card here updates its sprint progress."
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <Board boardId={boardId} />
      </div>
    </div>
  );
}
