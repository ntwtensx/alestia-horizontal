const mongoose = require('mongoose');

const alestiaMemorySchema = new mongoose.Schema(
  {
    discordId: { type: String, required: true, unique: true, index: true },
    aliases: { type: [String], default: [] },
    notes: { type: [String], default: [] },
    autoChatEnabled: { type: Boolean, default: false }
  },
  { timestamps: true }
);

module.exports = mongoose.models.AlestiaMemory || mongoose.model('AlestiaMemory', alestiaMemorySchema);