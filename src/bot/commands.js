import { SlashCommandBuilder } from 'discord.js';

export const commandData = [
  new SlashCommandBuilder()
    .setName('бункер')
    .setDescription('Открыть лобби игры «Бункер» в этом канале')
    .toJSON(),
  new SlashCommandBuilder()
    .setName('дурак')
    .setDescription('Создать лобби «Дурака» в этом канале (игра в браузере по ссылке)')
    .addBooleanOption((option) =>
      option
        .setName('переводной')
        .setDescription('Переводной вариант: карты можно переводить следующему игроку (по умолчанию — подкидной)')
        .setRequired(false),
    )
    .toJSON(),
];
