import { Controller, Headers, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { GoogleCalendarWatchService } from './google-calendar-watch.service';

@ApiTags('Public · Google Calendar')
@Controller('public/google/calendar/webhook')
export class GoogleCalendarWebhookController {
  constructor(private readonly watch: GoogleCalendarWatchService) {}

  @Post()
  receive(@Headers() headers: Record<string, string | undefined>) {
    this.watch.enqueuePullFromWebhookHeaders(headers);
    return { ok: true };
  }
}