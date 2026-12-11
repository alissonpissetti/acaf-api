import { Module } from '@nestjs/common';
import { SocialPostsManualReminderScheduler } from './social-posts-manual-reminder.scheduler';
import { SocialPostsSyncScheduler } from './social-posts-sync.scheduler';
import { SocialPostsModule } from './social-posts.module';

@Module({
  imports: [SocialPostsModule],
  providers: [SocialPostsSyncScheduler, SocialPostsManualReminderScheduler],
})
export class SocialPostsJobsModule {}