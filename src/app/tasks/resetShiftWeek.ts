import { config } from "../../lib/config";
import {
    endShiftWeek,
    getShiftDueTimestamp,
    NO_SHIFTS_MESSAGE,
    resetShiftWeek
} from "../../lib/shiftSystem";
import { scheduledTask } from "../../lib/tasks";

const { shiftLogsChannelId, staffGuildId, guildId } = config;

export default scheduledTask({
    name: "resetShiftWeek",
    schedule: "0 1 * * 1",
    async execute(client) {
        const guild = client.guilds.cache.get(staffGuildId ?? guildId);
        if (!guild) return;

        await endShiftWeek(client);
        const { pendingCount, targetByUser, weekStart } =
            await resetShiftWeek(guild);

        const shiftlogsChannel = guild.channels.cache.get(shiftLogsChannelId);
        if (shiftlogsChannel && shiftlogsChannel.isSendable()) {
            await shiftlogsChannel.send({
                content:
                    pendingCount === 0
                        ? NO_SHIFTS_MESSAGE
                        : `New shifts just dropped!!\n\n${Object.entries(
                              targetByUser
                          )
                              .map(
                                  ([userId, count]) =>
                                      `<@${userId}> - **${count} records**`
                              )
                              .join(
                                  "\n"
                              )}\n\nDue <t:${getShiftDueTimestamp(weekStart)}:f>`,
                allowedMentions: {
                    users: Object.entries(targetByUser)
                        .filter(([, count]) => count > 0)
                        .map(([userId]) => userId)
                }
            });
        }
    }
});
