import mongoose, { Schema, type ClientSession } from 'mongoose';

const EventSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  kind: { type: String, required: true },
  payload: { type: Schema.Types.Mixed },
}, { timestamps: true });
EventSchema.index({ userId: 1, _id: 1 });
export const PaperEventModel: mongoose.Model<any> = mongoose.models.PaperEvents || mongoose.model('PaperEvents', EventSchema);
export async function paperEvent(userId: unknown, kind: string, payload: unknown, session?: ClientSession) {
  await PaperEventModel.create([{ userId, kind, payload }], { session });
}
