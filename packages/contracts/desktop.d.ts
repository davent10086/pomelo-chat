export interface DesktopUser {
	id: number;
	username: string;
	name: string;
	avatar: string;
	phone: string;
	signature: string;
	created_at: string;
	[key: string]: unknown;
}
export interface DesktopAuth { token: string; user: DesktopUser }
export interface DesktopChat { room: string; type: 'private' | 'group'; receiverId: number; name: string }
export interface DesktopSnapshot { revision: number; auth: DesktopAuth | null; chat: DesktopChat | null }
export interface AssistantBounds { origin: string; width: number; height: number; x: number; y: number }
export interface DesktopBridge {
	openAssistant(): Promise<void>;
	onOpenAssistant(callback: () => void): () => void;
	focusMain(): Promise<void>;
	getRuntime(): { serverURL: string; packaged: boolean };
	setServer(value: string): Promise<void>;
	rememberAuth(auth: DesktopAuth | null): Promise<void>;
	downloadFile(storagePath: string, fileName?: string): Promise<void>;
	windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<boolean>;
	getSnapshot(): Promise<DesktopSnapshot>;
	publishAuth(auth: DesktopAuth | null): Promise<void>;
	invalidateAuth(token: string): Promise<void>;
	publishChat(chat: DesktopChat | null): Promise<void>;
	resizeAssistant(expanded: boolean, ticket: number, token: string): Promise<AssistantBounds>;
	dragAssistant(dx: number, dy: number): void;
	subscribe(callback: (snapshot: DesktopSnapshot) => void): () => void;
}
