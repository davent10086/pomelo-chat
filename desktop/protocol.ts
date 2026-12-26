import { sameOrigin } from './app-protocol';
import type { DesktopAuth, DesktopChat } from '@pomelo/contracts/desktop';
function validAuth(input: unknown): input is DesktopAuth | null {
  if (input === null) return true;
  const value = input as Partial<DesktopAuth>;
  const user = value?.user;
  return Boolean(value && typeof value.token === 'string' &&
    value.token.length > 0 && value.token.length <= 8192 && user &&
    Number.isSafeInteger(user.id) && user.id > 0 &&
    ['username', 'name', 'avatar', 'phone', 'signature', 'created_at'].every(
      key => typeof user[key] === 'string' && user[key].length <= 4096));
}

function validChat(input: unknown): input is DesktopChat | null {
  const value = input as DesktopChat | null;
  return value === null || Boolean(value && typeof value.room === 'string' &&
    value.room.length > 0 && value.room.length <= 128 && !value.room.startsWith('ai_') &&
    (value.type === 'private' || value.type === 'group') &&
    Number.isSafeInteger(value.receiverId) && value.receiverId > 0 &&
    typeof value.name === 'string' && value.name.length <= 256);
}

type Frame = { url: string };
type Contents = { mainFrame: Frame };
function trustedFrame(
  event: { sender: Contents; senderFrame: Frame | null },
  window: { isDestroyed(): boolean; webContents: Contents },
  origin: string,
  role: 'assistant' | 'main'
) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame) return false;
  try {
    const url = new URL(event.senderFrame.url);
    return sameOrigin(url.href, origin) && (role === 'assistant'
      ? url.pathname === '/desktop-assistant' : url.pathname !== '/desktop-assistant');
  } catch { return false; }
}

export { validAuth, validChat, trustedFrame };
