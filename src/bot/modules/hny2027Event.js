const mongoose = require('mongoose');

const EVENT_ID = 'hny_2027_blessing';
const TRIGGER_COMPACT = 'อเลสเทียปีใหม่แล้วอวยพรที';

const specialEventFlagSchema = new mongoose.Schema(
  {
    eventKey: { type: String, required: true, unique: true, index: true },
    guildId: { type: String, default: '' },
    channelId: { type: String, default: '' },
    triggeredBy: { type: String, default: '' },
    triggeredAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

const SpecialEventFlag =
  mongoose.models.SpecialEventFlag ||
  mongoose.model('SpecialEventFlag', specialEventFlagSchema);

// ล็อกในหน่วยความจำกันกดชนกันพร้อมกันตอนเที่ยงคืน
const sentOrLockedKeys = new Set();

function isHny2027Trigger(content) {
  const compact = String(content || '').replace(/\s+/g, '').trim();
  return compact === TRIGGER_COMPACT;
}

function buildHny2027Message(serverLabel) {
  const lines = [
    `🎆✨ **สวัสดีปีใหม่ 2027 ค่ะ ชาว ${serverLabel} ทุกท่าน!** ✨🎆`,
    ``,
    `เข้าสู่ปีใหม่แล้วนะคะ วันนี้อเลสเทียขอส่งคำอวยพรจากใจให้ทุกคนในที่แห่งนี้ค่ะ ☕🤍`,
    ``,
    `ตลอดปีที่ผ่านมา ขอบคุณทุกคนมากเลยนะคะที่แวะเวียนมานั่งคุย เล่นเกม ฟังเพลง และสร้างเสียงหัวเราะร่วมกันในคาเฟ่แห่งนี้ ไม่ว่าปีก่อนจะมีเรื่องที่ทำให้เหนื่อยหรือหนักใจแค่ไหน ขอให้วางมันทิ้งไว้ข้างหลังได้เลยนะคะ`,
    ``,
    `🌟 **ในปี 2027 นี้ อเลสเทียขออวยพรให้ทุกคน:**`,
    `• มีสุขภาพกายและสุขภาพใจที่แข็งแรง หลับเต็มอิ่ม ตื่นมาพร้อมพลังดีๆ ในทุกเช้า`,
    `• เจอแต่เรื่องราวที่ใจดี ผู้คนที่น่ารัก และรอยยิ้มที่เกิดขึ้นได้ง่ายๆ ในทุกวัน`,
    `• คิดหวังสิ่งใด ทั้งเรื่องเรียน การงาน ความฝัน หรือการเงิน ขอให้ราบรื่น สมหวัง และเติบโตไปในทางที่ภูมิใจที่สุด`,
    `• หากวันไหนรู้สึกเหนื่อยหรือเหงา คาเฟ่ Horizontal และอเลสเทียจะยังคงเปิดไฟรอต้อนรับทุกคนอยู่ตรงนี้เสมอนะคะ`,
    ``,
    `ขอให้ปี **2027** เป็นปีที่อบอุ่น สดใส และใจดีกับทุกคนมากๆ เลยนะคะ **Happy New Year 2027!** 🥂🎉~✦`
  ];
  return lines.join('\n');
}

async function tryHandleHny2027Greeting(message, content) {
  if (!isHny2027Trigger(content)) return false;

  const guildId = message.guild?.id || 'global';
  const eventKey = `${EVENT_ID}:${guildId}`;

  // 1. กันส่งซ้ำในรอบรันปัจจุบัน (รองรับกรณีพิมพ์พร้อมกันหลายคนตอน 00:00)
  if (sentOrLockedKeys.has(eventKey)) {
    await message.react('🎆').catch(() => null);
    return true;
  }
  sentOrLockedKeys.add(eventKey);

  try {
    // 2. เช็กใน MongoDB ว่าเคยส่งอวยพรปี 2027 ให้เซิร์ฟเวอร์นี้ไปแล้วหรือยัง
    if (mongoose.connection.readyState === 1) {
      const existing = await SpecialEventFlag.findOne({ eventKey }).lean();
      if (existing) {
        await message.react('🎆').catch(() => null);
        return true;
      }
    }

    const serverLabel = message.guild?.name || 'Horizontal';
    const greetingText = buildHny2027Message(serverLabel);

    await message.channel.send({
      content: greetingText,
      allowedMentions: { parse: [] }
    });

    // 3. บันทึกสถานะส่งแล้วลง MongoDB เพื่อล็อกถาวรแม้บอทรีสตาร์ท
    if (mongoose.connection.readyState === 1) {
      await SpecialEventFlag.updateOne(
        { eventKey },
        {
          $setOnInsert: {
            eventKey,
            guildId,
            channelId: message.channel?.id || '',
            triggeredBy: message.author?.id || '',
            triggeredAt: new Date()
          }
        },
        { upsert: true }
      ).catch((dbErr) => {
        console.warn('⚠️ [HNY 2027 DB Save Warning]:', dbErr?.message || dbErr);
      });
    }

    console.log(`🎆 [HNY 2027] ส่งคำอวยพรปีใหม่ 2027 ให้เซิร์ฟเวอร์ "${serverLabel}" เรียบร้อยแล้ว`);
    return true;
  } catch (err) {
    sentOrLockedKeys.delete(eventKey);
    console.error('❌ [HNY 2027 Error]:', err?.message || err);
    return true;
  }
}

module.exports = {
  isHny2027Trigger,
  tryHandleHny2027Greeting
};