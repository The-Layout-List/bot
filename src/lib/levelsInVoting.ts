import {
    DiscordAPIError,
    RESTJSONErrorCodes,
    type Client,
    type ThreadChannel
} from "discord.js";
import { config } from "./config";
import { db } from "./db";
import { logger } from "./logger";
import {
    NO_VOTES,
    formatThreadName,
    isRenamePending,
    parseThreadName,
    renameVoteThread,
    type VoteCounts
} from "./votes";

const { guildId } = config;

/**
 * Updates a voting thread's name to the current format. Archived threads can't
 * be renamed, so they are reopened in the meantime.
 */
async function reformatThread(
    thread: ThreadChannel,
    level: VoteCounts & { levelname: string | null }
): Promise<void> {
    const { archived } = thread;
    if (archived) await thread.setArchived(false);
    try {
        await renameVoteThread(thread, level, "Updating vote format");
    } finally {
        if (archived) await thread.setArchived(true);
    }
}

/**
 * Renames a voting thread if its name has valid votes but isn't formatted
 * properly, i.e. it still uses the old yes-no format, or someone edited the
 * counts without updating the percentage
 */
export async function normalizeThreadName(
    thread: ThreadChannel
): Promise<void> {
    const parsed = parseThreadName(thread.name);
    if (!parsed) return;

    const { levelname } = parsed;
    const votes = { ...NO_VOTES, ...parsed.votes };
    if (thread.name === formatThreadName(levelname, votes)) return;
    await reformatThread(thread, { levelname, ...votes });
}

/** Syncs the levels in voting with their threads' names (name and vote) */
export async function syncLevelsInVoting(client: Client<true>): Promise<void> {
    const list = (await db.levelInVoting.findMany()).map(
        (level) => level.discordid
    );

    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;

    for (const channelID of list) {
        if (!channelID) continue;

        let channel;
        try {
            // Archived threads usually aren't cached, so a thread that isn't
            // in the cache may still exist
            channel = await guild.channels.fetch(channelID);
        } catch (error) {
            if (
                !(error instanceof DiscordAPIError) ||
                error.code !== RESTJSONErrorCodes.UnknownChannel
            ) {
                logger.error(
                    `Scheduled - Error fetching thread ${channelID}, skipping...`,
                    error
                );
                continue;
            }

            // the thread doesn't exist anymore, so
            // delete it from the database...
            logger.warn(
                `Scheduled - Deleting reliable entry with ID ${channelID}`
            );
            await db.levelInVoting.deleteMany({
                where: {
                    discordid: channelID
                }
            });
            continue;
        }

        if (!channel?.isThread()) continue;

        // A vote was just added, the thread name isn't up to date yet
        if (isRenamePending(channelID)) continue;

        const parsed = parseThreadName(channel.name);
        if (!parsed) {
            logger.error(
                `Scheduled - Error processing thread ${channel.name}, skipping...`
            );
            continue;
        }

        await db.levelInVoting.updateMany({
            where: { discordid: channelID },
            data: { levelname: parsed.levelname, ...parsed.votes }
        });

        try {
            await normalizeThreadName(channel);
        } catch (error) {
            logger.error(
                `Scheduled - Error renaming thread ${channel.name}:`,
                error
            );
        }
    }
}

export interface ReformatResult {
    /** Threads that were renamed */
    renamed: number;
    /** Threads that already had the right name, or are about to */
    unchanged: number;
    /** Paused levels, which get the current format once they're unpaused */
    paused: number;
    /** IDs of the threads that couldn't be fetched or renamed */
    failed: string[];
}

/**
 * Renames the threads of all levels in voting to the current format, including
 * archived threads and those with names that can't be read. Never deletes
 * levels from the database, unlike syncLevelsInVoting.
 */
export async function reformatVoteThreads(
    client: Client<true>
): Promise<ReformatResult> {
    const result: ReformatResult = {
        renamed: 0,
        unchanged: 0,
        paused: 0,
        failed: []
    };

    const guild = await client.guilds.fetch(guildId);
    const levels = await db.levelInVoting.findMany();

    // Renames are rate limited per thread, for up to 10 minutes: do them all at
    // once so that a rate limited thread doesn't hold up the others
    await Promise.all(
        levels.map(async (level) => {
            if (!level.discordid) return;
            if (level.paused) {
                result.paused++;
                return;
            }

            try {
                const thread = await guild.channels.fetch(level.discordid);
                if (!thread?.isThread()) throw new Error("Not a thread");

                // Like when syncing, the thread's name takes priority over the
                // database, which is only used if the name can't be read
                const parsed = parseThreadName(thread.name);
                const entry = parsed
                    ? { ...level, levelname: parsed.levelname, ...parsed.votes }
                    : level;

                // Threads with a rename in progress are getting the new format
                if (
                    isRenamePending(thread.id) ||
                    thread.name === formatThreadName(entry.levelname, entry)
                ) {
                    result.unchanged++;
                    return;
                }

                await reformatThread(thread, entry);
                result.renamed++;
            } catch (error) {
                logger.error(
                    `Error reformatting thread ${level.discordid} (${level.levelname}):`,
                    error
                );
                result.failed.push(level.discordid);
            }
        })
    );

    return result;
}
