import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  SequenceCounter,
  SequenceCounterSchema,
} from './schemas/sequence-counter.schema';
import { SequenceService } from './sequence.service';

/**
 * Human-readable document numbering, shared by every module that needs it.
 *
 * GLOBAL because it is infrastructure rather than a domain: purchasing numbers
 * orders, sales numbers sales, and a future module will number something else.
 * Each passes its own `purpose`; none of them should have to import the others
 * to get a counter, and none should grow a private copy of the increment.
 *
 * Depends on nothing but Mongoose, so it can sit underneath every domain module
 * without creating a cycle.
 */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SequenceCounter.name, schema: SequenceCounterSchema },
    ]),
  ],
  providers: [SequenceService],
  exports: [SequenceService, MongooseModule],
})
export class SequenceModule {}
