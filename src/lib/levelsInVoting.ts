import type { Client, ThreadChannel } from "discord.js";
import { config } from "./config";
import { db } from "./db";
import { logger } from "./logger";
import {
    formatThreadName,
    isRenamePending,
    parseThreadName,
    renameVoteThread
} from "./votes";

const { guildId } = config;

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

    const { levelname, votes } = parsed;
    if (thread.name === formatThreadName(levelname, votes)) return;
    await renameVoteThread(
        thread,
        { levelname, ...votes },
        "Updating vote format"
    );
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
        const channel = guild.channels.cache.get(channelID);

        if (!channel) {
            // discord channel must not exist anymore, so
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

        if (!channel.isThread()) continue;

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
