import { SlashCommandBuilder, MessageFlags } from "discord.js";
import type {
    ChatInputCommand,
    CommandData,
    CommandMetadata
} from "commandkit";
import { commandGuilds } from "../../../lib/config";
import { db } from "../../../lib/db";
import { formatVotes } from "../../../lib/votes";

// No default member permissions: anyone can use this command
export const command: CommandData = new SlashCommandBuilder()
    .setName("viewvote")
    .setDescription("View the current vote of this thread's level")
    .toJSON();

export const metadata: CommandMetadata = { guilds: commandGuilds() };

export const chatInput: ChatInputCommand = async ({ interaction }) => {
    if (!interaction.inCachedGuild()) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const channel = interaction.channel;

    // if the current channel is not a thread
    if (!channel?.isThread()) {
        return await interaction.editReply(
            "Bro lock in this isnt a reliable thread"
        );
    }

    const dbEntry = await db.levelInVoting.findFirst({
        where: { discordid: channel.id }
    });

    if (!dbEntry)
        return await interaction.editReply(
            ":x: Couldn't find the level in the database!"
        );

    // Same as /vote status, paused votes aren't shown to users
    if (dbEntry.paused) {
        return await interaction.editReply(
            `The vote for _${dbEntry.levelname}_ is currently paused. Please contact a moderator for more info!`
        );
    }

    return await interaction.editReply(
        `Current vote for _${dbEntry.levelname}_:\n\n${formatVotes(dbEntry)}`
    );
};
