const mongoose = require('mongoose');

const liveBoardPanelSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'liveboard_queue_panel' },
    channelId: { type: String, required: true },
    messageId: { type: String, required: true }
  },
  { timestamps: true }
);

module.exports = mongoose.models.LiveBoardPanel || mongoose.model('LiveBoardPanel', liveBoardPanelSchema);