import {
    SlashCommandBuilder,
    EmbedBuilder,
    ButtonBuilder,
    ActionRowBuilder,
    ButtonStyle,
    AttachmentBuilder,
    MessageFlags
} from "discord.js";
import type {
    ChatInputCommand,
    CommandData,
    CommandMetadata
} from "commandkit";
import { logger } from "../../../lib/logger";
import { config, commandGuilds } from "../../../lib/config";
import { db } from "../../../lib/db";
import { getTextChannel } from "../../../lib/discord";
import {
    NO_VOTES,
    VOTE_OPTIONS,
    VOTE_TYPES,
    formatApproval,
    formatThreadName,
    formatVotes,
    formatVoteType,
    renameVoteThread,
    type VoteType
} from "../../../lib/votes";

const { submissionResultsID, guildId } = config;

export const command: CommandData = new SlashCommandBuilder()
    .setName("reliable")
    .setDescription("Staff list management")
    .addSubcommand((subcommand) =>
        subcommand
            .setName("vote")
            .setDescription("Add a vote to a level")
            .addStringOption((option) =>
                option
                    .setName("type")
                    .setDescription("The vote to add")
                    .setRequired(true)
                    .addChoices(
                        VOTE_TYPES.map((type) => ({
                            name: VOTE_OPTIONS[type].label,
                            value: type
                        }))
                    )
            )
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("viewvote")
            .setDescription("View a level's current vote")
    )
    .addSubcommand((subcommand) =>
        subcommand.setName("accept").setDescription("Accept a level")
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("reject")
            .setDescription("Reject a level")
            .addStringOption((option) =>
                option
                    .setName("reason")
                    .setDescription("The reason for rejecting the level")
                    .setRequired(true)
            )
            .addStringOption((option) =>
                option
                    .setName("images")
                    .setDescription(
                        "Links to images to send along with the rejection message (used so the images embed)"
                    )
            )
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("pause")
            .setDescription("Set a level's status to paused")
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("reset")
            .setDescription("Remove all of a level's votes")
    )
    .toJSON();

export const metadata: CommandMetadata = { guilds: commandGuilds() };

export const chatInput: ChatInputCommand = async ({ interaction }) => {
    if (!interaction.inCachedGuild()) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const channel = interaction.channel;

    if (interaction.options.getSubcommand() === "vote") {
        const type = interaction.options.getString("type", true) as VoteType;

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

        if (dbEntry.paused) {
            return await interaction.editReply(
                "This thread is paused, you can't vote on it!"
            );
        }

        let entry;
        try {
            await interaction.editReply({
                content: "Changing thread name, this could take a while..."
            });

            // get last 10 messages in channel
            const messages = await channel.messages.fetch({
                limit: 10
            });

            // find the most recent message that contains "vote: "
            const voteMessage = messages.find((msg) =>
                msg.content.toLowerCase().includes("vote:")
            );

            // pin the message
            if (voteMessage) await voteMessage.pin();

            // Count the vote before renaming the thread: renames can be rate
            // limited for minutes, and other votes may be added meanwhile
            entry = await db.levelInVoting.update({
                where: { id: dbEntry.id },
                data: { [type]: { increment: 1 } }
            });

            let message;
            try {
                message = await channel.send(
                    `The vote is now at **${formatApproval(entry)}**. The thread name is being updated!!`
                );
                await renameVoteThread(
                    channel,
                    entry,
                    `Vote added by ${interaction.user.username}`
                );
            } catch (e) {
                // The thread name has to match the database (see
                // syncLevelsInVoting), so don't count the vote
                await db.levelInVoting.update({
                    where: { id: dbEntry.id },
                    data: { [type]: { decrement: 1 } }
                });
                throw e;
            }

            await message.delete().catch((e) => logger.error(`Error: ${e}`));
        } catch (e) {
            logger.error(`Error: ${e}`);
            return await interaction.editReply(`Something went wrong: ${e}`);
        }

        const shared = (entry.shared ?? "").split(";");
        shared.pop();

        try {
            for (const user of shared) {
                const submitterDb = await db.submitter.findFirst({
                    where: {
                        discordid: { contains: user, mode: "insensitive" }
                    }
                });

                // check if the user has dmFlag set to true
                if (submitterDb?.dmFlag && entry.submitter) {
                    // get user by id of entry.submitter
                    const submitter = await interaction.guild.members.fetch(
                        entry.submitter
                    );
                    await submitter.send(
                        `The level _${entry.levelname}_ has received a new vote: ${formatVoteType(type)}\n\n${formatVotes(entry)}\n-# _To disable these messages, use the \`/vote dm\` command._`
                    );
                }
            }
        } catch (e) {
            // e.g. the submitter's DMs are closed, the vote still counts
            logger.error(`Error sending vote DMs: ${e}`);
        }

        return await interaction.editReply(
            `Added vote: ${formatVoteType(type)}\n\n${formatVotes(entry)}`
        );
    } else if (interaction.options.getSubcommand() === "viewvote") {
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

        return await interaction.editReply(
            `Current vote for _${dbEntry.levelname}_${dbEntry.paused ? " (paused)" : ""}:\n\n${formatVotes(dbEntry)}`
        );
    } else if (
        interaction.options.getSubcommand() === "accept" ||
        interaction.options.getSubcommand() === "reject"
    ) {
        const guild = await interaction.client.guilds.fetch(guildId);

        const command = interaction.options.getSubcommand();
        const submissionsChannel = getTextChannel(guild, submissionResultsID);

        // if the current channel is not a thread
        if (!channel?.isThread()) {
            return await interaction.editReply(
                "Bro lock in this isnt a reliable thread"
            );
        }

        const submission = await db.levelInVoting.findFirst({
            where: { discordid: channel.id }
        });
        if (!submission)
            return await interaction.editReply(
                ":x: Couldn't find the level in the database!"
            );
        await interaction.editReply("Fetching thread info...");

        const embed = new EmbedBuilder()
            .setTitle(
                command === "accept"
                    ? `Accepted: ${submission.levelname}`
                    : `Rejected: ${submission.levelname}`
            )
            .setColor(command === "accept" ? 0x00ff00 : 0xff0000)
            .setTimestamp();

        if (command === "reject")
            embed.setDescription(
                `Reason: ${interaction.options.getString("reason", true)}`
            );
        await interaction.editReply("Sending message...");
        const shared = (submission.shared ?? "").split(";");
        shared.pop();
        let pingMessage = "";
        for (const user of shared) pingMessage += `<@${user}> `;
        // add links to message
        const rawImgs = interaction.options.getString("images");
        const attachments: AttachmentBuilder[] = [];
        if (rawImgs) {
            const imgs = rawImgs.split(",");
            for (const img of imgs) {
                const attachment = new AttachmentBuilder(img.trim());
                attachments.push(attachment);
            }
        }

        const submissionMessage = await submissionsChannel.send({
            embeds: [embed],
            content: pingMessage,
            files: attachments
        });

        await submissionMessage.react("👍");
        await submissionMessage.react("👎");

        // i hate this so so so much
        const levelCount = await db.levelStats.findMany();

        await db.levelStats.update({
            where: { id: levelCount[0].id },
            data: {
                [command === "accept" ? "accepts" : "denies"]: { increment: 1 }
            }
        });

        await interaction.editReply({
            content: "Updating thread name..."
        });

        const message = await channel.send(
            `This level has been ${
                command === "accept" ? "accepted" : "rejected"
            }.`
        );

        await channel.setName(
            `${submission.levelname} (${
                command === "accept" ? "ACCEPTED" : "REJECTED"
            })`,
            `${command === "accept" ? "Accepted" : "Rejected"} by ${
                interaction.user.username
            }`
        ); // Set the channel name to the same thing but with the added yes

        await message.delete();

        // Create button to delete the thread
        const deleteThread = new ButtonBuilder()
            .setCustomId("deleteThread")
            .setLabel("Delete Thread")
            .setStyle(ButtonStyle.Danger);

        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            deleteThread
        );

        await interaction.editReply({
            content: "The thread has been updated!",
            components: command === "reject" ? [row] : []
        });
        if (command === "reject") {
            await channel.setLocked(true);
            await channel.setArchived(true);
        }

        await db.levelInVoting.deleteMany({
            where: { discordid: channel.id }
        });

        return;
    } else if (interaction.options.getSubcommand() === "pause") {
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

        await interaction.editReply({
            content: "Changing thread name, this could take a while..."
        });

        const message = await channel.send(
            `This level has been ` + (dbEntry.paused ? "unpaused." : "paused.")
        );

        await channel.setName(
            dbEntry.paused
                ? formatThreadName(dbEntry.levelname, dbEntry)
                : `${dbEntry.levelname} (PAUSED)`,
            `Paused by ${interaction.user.username}`
        ); // Set the channel name to the same thing but with pause

        await message.delete();

        // update entry in db
        await db.levelInVoting.updateMany({
            where: { discordid: channel.id },
            data: { paused: !dbEntry.paused }
        });

        await interaction.editReply(
            "The thread has been " + (dbEntry.paused ? "unpaused!" : "paused!")
        );

        const entry = dbEntry;

        const shared = (entry.shared ?? "").split(";");
        shared.pop();

        for (const user of shared) {
            const submitterDb = await db.submitter.findFirst({
                where: {
                    discordid: { contains: user, mode: "insensitive" }
                }
            });

            if (!submitterDb?.dmFlag || !entry.submitter) continue;
            // get user by id of entry.submitter
            const submitter = await interaction.guild.members.fetch(
                entry.submitter
            );
            await submitter.send(
                `Voting for the level _${dbEntry.levelname}_ has been ` +
                    (dbEntry.paused
                        ? `unpaused. `
                        : `paused. Please DM a mod for more info!`) +
                    `\n-# _To disable these messages, use the \`/vote dm\` command._`
            );
        }
    } else if (interaction.options.getSubcommand() === "reset") {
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

        await interaction.editReply({
            content: "Changing thread name, this could take a while..."
        });

        const message = await channel.send(`The vote has been reset.`);

        await channel.setName(
            formatThreadName(dbEntry.levelname, NO_VOTES),
            `Reset by ${interaction.user.username}`
        );

        await message.delete();

        // update entry in db
        await db.levelInVoting.updateMany({
            where: { discordid: channel.id },
            data: NO_VOTES
        });

        await interaction.editReply("The vote has been reset!");

        const entry = dbEntry;

        const shared = (entry.shared ?? "").split(";");
        shared.pop();

        for (const user of shared) {
            const submitterDb = await db.submitter.findFirst({
                where: {
                    discordid: { contains: user, mode: "insensitive" }
                }
            });

            if (!submitterDb?.dmFlag || !entry.submitter) continue;
            // get user by id of entry.submitter
            const submitter = await interaction.guild.members.fetch(
                entry.submitter
            );
            await submitter.send(
                `The vote for the level _${dbEntry.levelname}_ has been reset.\n-# _To disable these messages, use the \`/vote dm\` command._`
            );
        }
    }
};
