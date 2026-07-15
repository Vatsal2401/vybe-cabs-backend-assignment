import { Module } from '@nestjs/common';
import { GeoSearchService } from './geo-search.service';

@Module({
  providers: [GeoSearchService],
  exports: [GeoSearchService],
})
export class MatchingModule {}
