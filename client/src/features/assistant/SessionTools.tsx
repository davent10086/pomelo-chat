import type { ReactNode } from 'react';
import type { IMessageListItem } from '@/components/ChatTool/type';
import type { useAssistantSession } from './useAssistantSession';
import { lazy, Suspense } from 'react';
const AgentPanel = lazy(() => import('./AgentPanel'));
const MemoryManager = lazy(() => import('./MemoryManager'));

type Session = ReturnType<typeof useAssistantSession>;

export function AssistantTools({
	assistant,
	normalRoom,
	review,
	chatList,
	chooseRoom,
	insertAgentText
}: {
	assistant: Session;
	normalRoom?: string;
	review?: ReactNode;
	chatList: IMessageListItem[];
	chooseRoom: (item: IMessageListItem, sourceId?: number) => void;
	insertAgentText: (text?: string) => void;
}) {
	const {
		agentResult,
		liveAgentEvents,
		agentStreaming,
		memoryEnabled,
		assistantTasks,
		taskLoading,
		pendingActionId,
		selectedTaskRoom,
		taskCandidateResult,
		taskCandidateLoading,
		selectedTaskIndexes,
		taskActionStatus,
		openMemoryManager,
		handleMemoryEnabledChange,
		generateTaskCandidates,
		checkOrRetryTaskAction,
		confirmSelectedTasks,
		cancelSelectedTasks,
		confirmAgentAction,
		checkAgentAction,
		cancelAgentAction,
		updateAssistantTask
	} = assistant;
	const jumpToTaskSource = (id: number) => {
		const item = chatList.find(chat => chat.room === selectedTaskRoom);
		if (item) chooseRoom(item, id);
	};
	return (
		<Suspense fallback={<div role="status">正在加载助手…</div>}>
			<AgentPanel
				review={review}
				onTasksOpen={
					normalRoom
						? () => {
								if (selectedTaskRoom !== normalRoom && !taskCandidateResult?.action?.confirmationId)
									assistant.selectTaskRoom(normalRoom);
								void assistant.refreshTasks();
							}
						: undefined
				}
				result={agentResult}
				liveEvents={liveAgentEvents}
				streaming={agentStreaming}
				tasks={assistantTasks}
				tasksLoading={taskLoading}
				memoryEnabled={memoryEnabled}
				pendingActionId={pendingActionId}
				onMemoryEnabledChange={handleMemoryEnabledChange}
				onOpenMemoryManager={openMemoryManager}
				onInsertText={insertAgentText}
				onConfirmAction={confirmAgentAction}
				onCancelAction={cancelAgentAction}
				onCheckAction={checkAgentAction}
				onUpdateTask={updateAssistantTask}
				conversations={chatList}
				selectedRoom={selectedTaskRoom}
				onSelectRoom={room => {
					assistant.selectTaskRoom(room);
				}}
				onGenerateTasks={generateTaskCandidates}
				taskCandidateResult={taskCandidateResult}
				taskCandidateLoading={taskCandidateLoading}
				selectedTaskIndexes={selectedTaskIndexes}
				onSelectedTaskIndexesChange={assistant.selectTaskIndexes}
				taskActionStatus={taskActionStatus}
				onConfirmSelectedTasks={confirmSelectedTasks}
				onCancelSelectedTasks={cancelSelectedTasks}
				onCheckTaskStatus={checkOrRetryTaskAction}
				onJumpToSource={jumpToTaskSource}
			/>
		</Suspense>
	);
}

export function AssistantMemory({ assistant }: { assistant: Session }) {
	const { memoryModalOpen, memoryList, memoryLoading, memoryEnabled, handleMemoryEnabledChange, deleteMemory } =
		assistant;
	if (!memoryModalOpen) return null;
	return (
		<Suspense fallback={null}>
			<MemoryManager
				open={memoryModalOpen}
				memories={memoryList}
				loading={memoryLoading}
				memoryEnabled={memoryEnabled}
				onClose={assistant.closeMemoryManager}
				onMemoryEnabledChange={handleMemoryEnabledChange}
				onDelete={deleteMemory}
			/>
		</Suspense>
	);
}
