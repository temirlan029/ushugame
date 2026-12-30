import { SlashCommandBuilder } from 'discord.js';

export const commandData = [
  new SlashCommandBuilder()
    .setName('бункер')
    .setDescription('Открыть лобби игры «Бункер» в этом канале')
    .toJSON(),
];
