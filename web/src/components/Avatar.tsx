/** A user's avatar: their chosen emoji, or the first letter of their name, on their color. */
import type { Avatar as AvatarChoice } from '../api';

export function Avatar({ avatar, name, size = 32 }: { avatar: AvatarChoice; name: string; size?: number }) {
  return (
    <span className="avatar-face" style={{ background: avatar.color, width: size, height: size, fontSize: size * (avatar.emoji ? 0.55 : 0.45) }} aria-hidden="true">
      {avatar.emoji ?? name.slice(0, 1).toUpperCase()}
    </span>
  );
}
