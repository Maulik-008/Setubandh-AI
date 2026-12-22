import { Module } from '@nestjs/common';
import { SavedRepliesController } from './saved-replies.controller';
import './saved-replies.openapi';
import { SavedRepliesRepository } from './saved-replies.repository';
import { SavedRepliesService } from './saved-replies.service';

/** Saved replies (M1-21, FR-INBOX-47): `/v1/canned-responses`. */
@Module({
  controllers: [SavedRepliesController],
  providers: [SavedRepliesRepository, SavedRepliesService],
})
export class SavedRepliesModule {}
