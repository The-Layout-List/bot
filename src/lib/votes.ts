import type { ThreadChannel } from "discord.js";
import { config } from "./config";

/**
 * Every vote option, from most to least approving. The keys are also the names
 * of the columns that store each option's count (see LevelInVoting in
 * schema.prisma), and of the emojis in config.json.
 *
 * `approval` is how much a vote counts towards the approval percentage (0-1),
 * or null if it doesn't count at all.
 */
export const VOTE_OPTIONS = {
    strongYes: { label: "Yes. I feel strongly about this.", approval: 1 },
    yes: { label: "Yes. I do not feel strongly about this.", approval: 0.75 },
    neutral: { label: "I am neutral about this.", approval: 0.5 },
    no: { label: "No. I do not feel strongly about this.", approval: 0.25 },
    strongNo: { label: "No. I feel strongly about this.", approval: 0 },
    abstain: { label: "I am abstaining from this vote.", approval: null }
} as const satisfies Record<string, { label: string; approval: number | null }>;

export type VoteType = keyof typeof VOTE_OPTIONS;
export type VoteCounts = Record<VoteType, number>;

export const VOTE_TYPES = Object.keys(VOTE_OPTIONS) as VoteType[];

export const NO_VOTES: Readonly<VoteCounts> = {
    strongYes: 0,
    yes: 0,
    neutral: 0,
    no: 0,
    strongNo: 0,
    abstain: 0
};

/**
 * Approval percentage of a vote: 100 if everyone strongly approves, 50 if the
 * vote is neutral overall, 0 if everyone strongly disapproves. Abstains are
 * ignored; null if there is nothing else to count.
 */
export function getApproval(votes: VoteCounts): number | null {
    let total = 0;
    let approval = 0;
    for (const type of VOTE_TYPES) {
        const weight = VOTE_OPTIONS[type].approval;
        if (weight === null) continue;
        total += votes[type];
        approval += votes[type] * weight;
    }
    return total === 0 ? null : Math.round((approval / total) * 100);
}

/** e.g. `71%`, or `N/A` if nobody has voted (or everyone abstained) */
export function formatApproval(votes: VoteCounts): string {
    const approval = getApproval(votes);
    return approval === null ? "N/A" : `${approval}%`;
}

/** The option's label, preceded by its emoji if there is one in the config */
export function formatVoteType(type: VoteType): string {
    const { label } = VOTE_OPTIONS[type];
    const emojiId = config.voteEmojis[type];
    return emojiId ? `<:${type}:${emojiId}> ${label}` : label;
}

/** Approval percentage followed by the number of votes for each option */
export function formatVotes(votes: VoteCounts): string {
    return [
        `Approval: **${formatApproval(votes)}**`,
        ...VOTE_TYPES.map(
            (type) => `${formatVoteType(type)} - **${votes[type]}**`
        )
    ].join("\n");
}

/** Votes that can be read from a thread name, which may not have abstains */
type ThreadNameVotes = Omit<VoteCounts, "abstain"> & { abstain?: number };

/**
 * Name of a level's voting thread, e.g. `Level 83% (3-2-1-0-0)`. The counts
 * are in the same order as VOTE_OPTIONS, without the abstains.
 */
export function formatThreadName(
    levelname: string | null,
    votes: VoteCounts
): string {
    const counts = VOTE_TYPES.filter((type) => type !== "abstain")
        .map((type) => votes[type])
        .join("-");
    return `${levelname} ${formatApproval(votes)} (${counts})`;
}

/**
 * Reads the level name and votes back from a thread name. The percentage is
 * ignored, since it can be worked out from the counts. `abstain` is left out of
 * the votes if it isn't in the name, so that it doesn't overwrite the database.
 *
 * Also accepts names that end with the number of abstains, and the `Level 5-3`
 * format used when votes were only yes or no, which are counted as strong yeses
 * and strong nos.
 */
export function parseThreadName(
    name: string
): { levelname: string; votes: ThreadNameVotes } | null {
    const match = name.match(
        /^(.*)\s(?:\d+%|N\/A)\s\((\d+)-(\d+)-(\d+)-(\d+)-(\d+)(?:-(\d+))?\)$/
    );
    if (match) {
        const [strongYes, yes, neutral, no, strongNo] = match
            .slice(2, 7)
            .map(Number);
        const votes = { strongYes, yes, neutral, no, strongNo };
        return {
            levelname: match[1],
            votes: match[7] ? { ...votes, abstain: Number(match[7]) } : votes
        };
    }

    const legacyMatch = name.match(/^(.*)\s(\d+)-(\d+)$/);
    if (legacyMatch)
        return {
            levelname: legacyMatch[1],
            votes: {
                ...NO_VOTES,
                strongYes: parseInt(legacyMatch[2]),
                strongNo: parseInt(legacyMatch[3])
            }
        };

    return null;
}

// thread id -> number of renames in progress
const pendingRenames = new Map<string, number>();

/**
 * Whether a voting thread is still being renamed, i.e. its name may be behind
 * the database. Discord only allows 2 renames per 10 minutes, so this can take
 * a while.
 */
export const isRenamePending = (threadId: string): boolean =>
    pendingRenames.has(threadId);

/** Updates a voting thread's name to match its level's votes */
export async function renameVoteThread(
    thread: ThreadChannel,
    level: VoteCounts & { levelname: string | null },
    reason: string
): Promise<void> {
    const name = formatThreadName(level.levelname, level);

    pendingRenames.set(thread.id, (pendingRenames.get(thread.id) ?? 0) + 1);
    try {
        await thread.setName(name, reason);
    } finally {
        const remaining = (pendingRenames.get(thread.id) ?? 1) - 1;
        if (remaining > 0) pendingRenames.set(thread.id, remaining);
        else pendingRenames.delete(thread.id);
    }
}
