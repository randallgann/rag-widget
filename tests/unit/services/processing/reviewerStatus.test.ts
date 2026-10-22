/** The reviewer's #34 P3 status repros (docs/review/issue-34-p3/01-reviewer-status.test.ts.txt), unchanged. */
import {jest,it,expect,beforeEach} from '@jest/globals';
jest.mock('@google-cloud/pubsub',()=>({PubSub:jest.fn(()=>({subscription:()=>({})}))}));
jest.mock('../../../../src/config/environment',()=>({config:{gcp:{projectId:'synthetic',pubsub:{videoProcessingStatusSubscription:'synthetic'}}}}));
jest.mock('../../../../src/config/logger',()=>({logger:{info:jest.fn(),warn:jest.fn(),debug:jest.fn(),error:jest.fn()}}));
jest.mock('../../../../src/db/models/Video',()=>({__esModule:true,default:{}}));
jest.mock('../../../../src/db/models/Channel',()=>({__esModule:true,default:{}}));
const mockFindUpload=jest.fn<(...a:unknown[])=>Promise<unknown>>();
const mockFindContent=jest.fn<(...a:unknown[])=>Promise<unknown>>();
jest.mock('../../../../src/db/models/Upload',()=>({__esModule:true,default:{findByPk:(...a:unknown[])=>mockFindUpload(...a)}}));
jest.mock('../../../../src/db/models/ContentSource',()=>({__esModule:true,default:{findByPk:(...a:unknown[])=>mockFindContent(...a)}}));
const mockRefundUpload=jest.fn<(...a:unknown[])=>Promise<unknown>>(),mockRefundContent=jest.fn<(...a:unknown[])=>Promise<unknown>>();
jest.mock('../../../../src/services/uploads/uploadBilling',()=>({refundUploadAttempt:(...a:unknown[])=>mockRefundUpload(...a)}));
jest.mock('../../../../src/services/content/contentBilling',()=>({refundContentAttempt:(...a:unknown[])=>mockRefundContent(...a)}));
import {VideoProcStatusSubscriber} from '../../../../src/services/processing/videoProcStatusSubscriber';
beforeEach(()=>{jest.clearAllMocks();mockRefundUpload.mockResolvedValue(true);mockRefundContent.mockResolvedValue(true)});
it.each(['processing','completed'])('review: upload %s must not be refunded by a retryable/stale failure',async(status)=>{
 const row={id:'up-1',userId:'owner',processingStatus:status,update:jest.fn(async(p:unknown)=>Object.assign(row,p))};mockFindUpload.mockResolvedValue(row);
 const subscriber=new VideoProcStatusSubscriber() as unknown as {handleUploadStatus(d:unknown):Promise<void>};
 await subscriber.handleUploadStatus({type:'document',upload_id:'up-1',stage:'failed',final:status==='completed',details:'old worker retry'});
 expect(mockRefundUpload).not.toHaveBeenCalled();expect(row.processingStatus).toBe(status);
});
it.each(['processing','completed'])('review: widget content %s must not be refunded by a retryable/stale failure',async(status)=>{
 const row={id:'c-1',widgetId:'w-1',userId:'owner',processingStatus:status,update:jest.fn(async(p:unknown)=>Object.assign(row,p))};mockFindContent.mockResolvedValue(row);
 const subscriber=new VideoProcStatusSubscriber() as unknown as {handleWidgetContentStatus(d:unknown):Promise<void>};
 await subscriber.handleWidgetContentStatus({type:'widget_content',content_source_id:'c-1',widget_id:'w-1',status:'failed',final:status==='completed',error:'old worker retry'});
 expect(mockRefundContent).not.toHaveBeenCalled();expect(row.processingStatus).toBe(status);
});
