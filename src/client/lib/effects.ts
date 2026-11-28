import { useEffect } from 'react';
import { isRevealHighlight, type Effect } from '@shared/sync';
import type { LiveSnapshot } from '@shared/types';
import { audio } from './audio';

/** Map a fresh server event to its sound. Rejected bids never reach here (only committed events do). */
export function playEffect(e: Effect) {
  switch (e.kind) {
    case 'BID':
      audio.play('BID');
      break;
    case 'SOLD':
      audio.play('SOLD');
      break;
    case 'UNSOLD':
    case 'CANCELLED':
      audio.play('UNSOLD');
      break;
    case 'PLAYER_INTRO':
      audio.play('PLAYER_INTRO');
      break;
    case 'REVEAL':
      // Each reveal gets a sting; the big moments get the SOLD fanfare.
      audio.play(isRevealHighlight(e.data) ? 'SOLD' : 'PLAYER_INTRO');
      break;
    case 'MUSIC_ON':
      audio.setMusicWanted(true);
      break;
    case 'MUSIC_OFF':
      audio.setMusicWanted(false);
      break;
    default:
      break;
  }
}

/** Keep the local audio engine configured from the authoritative snapshot (silently). */
export function useAudioSync(snapshot: LiveSnapshot | null) {
  const audioKey = snapshot ? JSON.stringify(snapshot.audio) : '';
  const music = snapshot?.auction.musicPlaying ?? false;
  useEffect(() => {
    if (snapshot) audio.configure(snapshot.audio);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioKey]);
  useEffect(() => {
    if (snapshot) audio.setMusicWanted(music && snapshot.auction.status !== 'ARCHIVED');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [music, !!snapshot]);
}
