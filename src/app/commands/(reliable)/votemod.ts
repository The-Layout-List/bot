import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from "discord.js";
import type {
    ChatInputCommand,
    CommandData,
    CommandMetadata
} from "commandkit";
import { config, commandGuilds } from "../../../lib/config";
import { logger } from "../../../lib/logger";
import {
    normalizeThreadName,
    reformatVoteThreads,
    syncLevelsInVoting
} from "../../../lib/levelsInVoting";
import { db } from "../../../lib/db";
import {
    NO_VOTES,
    formatThreadName,
    parseThreadName
} from "../../../lib/votes";

const { guildId, debug } = config;

const UNREADABLE_THREAD_NAME = `:x: Couldn't read the vote from the thread name, it should look like \`${formatThreadName("Level name", { ...NO_VOTES, strongYes: 3, no: 1 })}\` (strong yes, yes, neutral, no, strong no)`;

export const command: CommandData = new SlashCommandBuilder()
    .setName("votemod")
    .setDescription("Moderator commands for levels in voting")
    .addSubcommand((subcommand) =>
        subcommand
            .setName("set")
            .setDescription("Update the information of a level in voting")
    )
    .addSubcommand((subcommand) =>
        subcommand.setName("debugclear").setDescription("Don't run this pls")
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("ban")
            .setDescription("Submission ban a user")
            .addUserOption((option) =>
                option
                    .setName("submitter")
                    .setDescription("The user to ban from submitting")
                    .setRequired(true)
            )
            .addIntegerOption((option) =>
                option
                    .setName("unban")
                    .setDescription("Whether to unban this user")
                    .addChoices(
                        { name: "Yes", value: 1 },
                        { name: "No", value: 0 }
                    )
            )
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("insert")
            .setDescription(
                "Start a new voting (debug, for if this thread wasn't created by the bot)"
            )
            .addUserOption((option) =>
                option
                    .setName("submitter")
                    .setDescription("The name of the user to insert")
                    .setRequired(true)
            )
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("stats")
            .setDescription("Display monthly stats for list submissions.")
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("sync")
            .setDescription("Manually update the data for submitted levels")
    )
    .addSubcommand((subcommand) =>
        subcommand
            .setName("reformat")
            .setDescription(
                "Rename all voting threads to the current vote format"
            )
    )
    .toJSON();

export const metadata: CommandMetadata = { guilds: commandGuilds() };

export const chatInput: ChatInputCommand = async ({ interaction }) => {
    if (!interaction.inCachedGuild()) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (interaction.options.getSubcommand() === "setsubmissions") {
        const cmdUser = interaction.options.getString("user");
        const count = interaction.options.getInteger("submissions");

        // set submissions to 0
        try {
            await db.submitter.updateMany({
                where: cmdUser ? { discordid: cmdUser } : {},
                data: { submissions: count || 0 }
            });
        } catch (error) {
            logger.info(`Failed to reset submissions: ${error}`);
            return await interaction.editReply(
                ":x: Something went wrong while resetting the submissions; please try again later"
            );
        }

        return await interaction.editReply(
            ":white_check_mark: Submissions have been reset"
        );
    } else if (interaction.options.getSubcommand() === "debugclear") {
        if (!debug) return await interaction.reply("Nope!");
        try {
            await db.levelInVoting.deleteMany({ where: {} });
            await db.submitter.deleteMany({ where: {} });
        } catch (error) {
            logger.error(error);
            return interaction.editReply(
                ":x: An error occurred while clearing the levels in voting. Please try again later."
            );
        }

        return interaction.editReply(":white_check_mark: Levels cleared!");
    } else if (interaction.options.getSubcommand() === "insert") {
        const channel = interaction.channel;
        if (!channel?.isThread())
            return await interaction.editReply(
                "Bro lock in this isnt a reliable thread"
            );
        const user = interaction.options.getUser("submitter", true);
        const parsed = parseThreadName(channel.name);
        if (!parsed) return await interaction.editReply(UNREADABLE_THREAD_NAME);

        let submitter;
        submitter = await db.submitter.findFirst({
            where: { discordid: user.id }
        });
        if (!submitter) {
            // create submitter
            submitter = await db.submitter.create({
                data: {
                    discordid: user.id,
                    submissions: 0,
                    dmFlag: false,
                    banned: false
                }
            });
        }

        await db.levelInVoting.create({
            data: {
                levelname: parsed.levelname,
                submitter: user.id,
                discordid: channel.id,
                ...parsed.votes,
                shared: `${submitter.discordid};`,
                paused: false
            }
        });
        await normalizeThreadName(channel);
        await interaction.editReply(":white_check_mark: Vote inserted!");
    } else if (interaction.options.getSubcommand() === "set") {
        const channel = interaction.channel;
        if (!channel?.isThread())
            return await interaction.editReply(
                "Bro lock in this isnt a reliable thread"
            );
        const parsed = parseThreadName(channel.name);
        if (!parsed) return await interaction.editReply(UNREADABLE_THREAD_NAME);

        const level = await db.levelInVoting.findFirst({
            where: { discordid: channel.id }
        });

        if (!level) return await interaction.editReply(":x: level not found");

        await db.levelInVoting.updateMany({
            where: {
                discordid: channel.id
            },
            data: {
                levelname: parsed.levelname,
                ...parsed.votes
            }
        });
        await normalizeThreadName(channel);
        await interaction.editReply(":white_check_mark: Vote updated!");
    } else if (interaction.options.getSubcommand() === "submitban") {
        const user = await interaction.options.getUser("submitter", true);
        const unban = await interaction.options.getInteger("unban");
        if (unban === 1) {
            await db.submitter.updateMany({
                where: {
                    discordid: user.id
                },
                data: {
                    banned: false
                }
            });
            return await interaction.editReply("The user has been unbanned");
        }
        await db.submitter.updateMany({
            where: {
                discordid: user.id
            },
            data: {
                banned: true
            }
        });

        const guild = await interaction.client.guilds.fetch(guildId);

        const levels = await db.levelInVoting.findMany({
            where: { submitter: user.id }
        });

        levels.forEach(async (level) => {
            const channel = guild.channels.cache.get(level.discordid ?? "");
            if (!channel?.isThread()) return;

            await channel.send(
                `:x: The submitter of this level has been submission banned, rejecting...`
            );

            await channel.setName(`${level.levelname} (REJECTED)`);

            await channel.setLocked(true);
            await channel.setArchived(true);
        });

        await db.levelInVoting.deleteMany({
            where: { submitter: user.id }
        });

        return await interaction.editReply(":x: This user has been banned!");
    } else if (interaction.options.getSubcommand() === "stats") {
        // i blame sequelize
        const dbInfo = await db.levelStats.findMany();
        const modInfo = dbInfo[0];

        const modInfoEmbed = new EmbedBuilder()
            .setColor(0xffbf00)
            .setTitle("Monthly submission info")
            .addFields(
                {
                    name: "Total submissions:",
                    value: `${modInfo.submissions}`,
                    inline: true
                },
                {
                    name: "Accepted levels:",
                    value: `${modInfo.accepts}`,
                    inline: true
                },
                {
                    name: "Denied levels:",
                    value: `${modInfo.denies}`,
                    inline: true
                }
            );

        return await interaction.editReply({
            embeds: [modInfoEmbed]
        });
    } else if (interaction.options.getSubcommand() === "sync") {
        await syncLevelsInVoting(interaction.client);
        return await interaction.editReply(":white_check_mark:");
    } else if (interaction.options.getSubcommand() === "reformat") {
        await interaction.editReply(
            "Renaming the voting threads, this could take a while..."
        );

        const { renamed, unchanged, paused, failed } =
            await reformatVoteThreads(interaction.client);

        const lines = [
            `:white_check_mark: Renamed **${renamed}** threads (${unchanged} already up to date, ${paused} paused)`
        ];
        if (failed.length > 0) {
            // Not all of them may fit in the message
            const shown = failed.slice(0, 50).map((id) => `<#${id}>`);
            if (failed.length > shown.length) shown.push("...");
            lines.push(
                `:x: Couldn't rename **${failed.length}** threads: ${shown.join(" ")}`
            );
        }
        return await interaction.editReply(lines.join("\n"));
    }
};
