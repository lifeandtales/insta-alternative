export const chatStickers = [
    { id: 'big-smile', title: 'BIG SMILE', mood: 'Happy', color: 'gold' },
    { id: 'good-vibes', title: 'GOOD VIBES', mood: 'Happy', color: 'mint' },
    { id: 'ha-ha', title: 'HA HA!', mood: 'Funny', color: 'peach' },
    { id: 'no-way', title: 'NO WAY!', mood: 'Funny', color: 'lavender' },
    { id: 'thanks', title: 'THANKS!', mood: 'Thank you', color: 'mint' },
    { id: 'you-rock', title: 'YOU ROCK', mood: 'Thank you', color: 'rose' },
    { id: 'lets-go', title: 'LET’S GO!', mood: 'Celebration', color: 'lavender' },
    { id: 'you-did-it', title: 'YOU DID IT!', mood: 'Celebration', color: 'gold' },
    { id: 'much-love', title: 'MUCH LOVE', mood: 'Love', color: 'rose' },
    { id: 'big-hug', title: 'BIG HUG', mood: 'Love', color: 'mint' },
    { id: 'sending-care', title: 'HERE FOR YOU', mood: 'Sad', color: 'lavender' },
    { id: 'rough-day', title: 'ROUGH DAY', mood: 'Sad', color: 'rose' },
    { id: 'wow', title: 'WOW!', mood: 'Surprised', color: 'gold' },
    { id: 'oh-really', title: 'OH, REALLY?', mood: 'Surprised', color: 'peach' },
];

export const getChatSticker = id => chatStickers.find(sticker => sticker.id === id);
