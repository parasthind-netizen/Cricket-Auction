import type { IncrementBand as IncrementBandLike } from '@shared/rules';
import type { AuctionStatus, Availability, DisplaySettings, AudioSettings, Gender, PlayerRole, Theme } from '@shared/types';
export type { AuctionStatus, Availability, DisplaySettings, AudioSettings, Gender, PlayerRole, Theme };

export interface AuctionSummary {
  id: string;
  name: string;
  season: string | null;
  status: AuctionStatus;
  eventDate: string | null;
  createdAt: string;
  teams: number;
  players: number;
  sold: number;
  unsold: number;
  recoveryRequired: boolean;
}

export interface AuctionDetail {
  id: string;
  name: string;
  season: string | null;
  description: string | null;
  eventDate: string | null;
  timezone: string;
  companyName: string | null;
  companyLogoId: string | null;
  backgroundId: string | null;
  sponsorText: string | null;
  theme: Theme;
  status: AuctionStatus;
  version: number;
  currentRound: number;
  currencyMode: 'POINTS' | 'INR';
  inrPerPoint: number;
  defaultBasePrice: number;
  defaultTeamBudget: number;
  incrementMode: 'FIXED' | 'BANDS';
  fixedIncrement: number;
  allowJumpBids: boolean;
  musicPlaying: boolean;
  incrementBands: IncrementBandLike[];
  playerTimerSec: number;
  antiSnipeEnabled: boolean;
  antiSnipeWindowSec: number;
  antiSnipeResetSec: number;
  resultDisplaySec: number;
  advanceMode: 'MANUAL' | 'AUTO';
  holdAtTimerEnd: boolean;
  femaleFirst: boolean;
  minSquadSize: number;
  maxSquadSize: number;
  reserveForMinSquad: boolean;
  captainInSquad: boolean;
  shuffleOrder: boolean;
  roleTargets: Record<string, number>;
  display: Partial<DisplaySettings>;
  audio: Partial<AudioSettings>;
  audiencePinEnabled: boolean;
  recoveryRequired: boolean;
  recoveryReason: string | null;
  rounds: Array<{ id: string; number: number; name: string }>;
}

export interface Player {
  id: string;
  employeeId: string;
  fullName: string;
  department: string | null;
  email: string | null;
  role: PlayerRole;
  battingStyle: string | null;
  bowlingStyle: string | null;
  profile: string | null;
  availability: Availability;
  gender: Gender | null;
  defaultBasePrice: number | null;
  category: string | null;
  photoId: string | null;
  privateNotes: string | null;
  archivedAt: string | null;
}

export interface TeamRow {
  id: string;
  auctionId: string;
  name: string;
  shortName: string;
  primaryColor: string;
  secondaryColor: string;
  logoId: string | null;
  captainUserId: string | null;
  captain: { id: string; displayName: string; username: string } | null;
  initialBudget: number;
  budgetTotal: number;
  spent: number;
  squadCount: number;
  minSquadSize: number | null;
  maxSquadSize: number | null;
  sortOrder: number;
  remaining: number;
  maxBid: number;
  squadTotal: number;
  captainCounted: boolean;
  composition: Record<string, number>;
}

export interface UserRow {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  role: 'ADMIN' | 'CAPTAIN';
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  teams: Array<{ id: string; name: string; auctionId: string; auction: { name: string; status: AuctionStatus } }>;
}

export interface EnrollmentRow {
  id: string;
  status: string;
  basePriceOverride: number | null;
  effectiveBasePrice: number;
  category: string | null;
  player: { id: string; fullName: string; employeeId: string; department: string | null; role: PlayerRole; availability: Availability; photoId: string | null; defaultBasePrice: number | null };
  sale: { teamName: string; amount: number } | null;
  appearances: Array<{ id: string; status: string; round: number; basePrice: number; highestAmount: number | null; bidCount: number; queuePosition: number; cancelReason: string | null }>;
}
