const mongoose = require('mongoose');

const groupSchema = new mongoose.Schema({
    roomId: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    owner: { type: String, default: '' },          // grubu kuran kişi (silme yetkisi)
    timestamp: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Group', groupSchema);
