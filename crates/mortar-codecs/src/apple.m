// AVFoundation bridge. The serial Rust reader owns one retained handle.
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
@interface MortarTrack : NSObject
@property(nonatomic,strong) AVURLAsset *asset;
@property(nonatomic,strong) AVAssetTrack *track;
@property(nonatomic,strong) AVAssetReader *reader;
@property(nonatomic,strong) AVAssetReaderTrackOutput *output;
@property BOOL audio;
@property BOOL ten;
@property int format;
@property double last;
@property double until;
@end
@implementation MortarTrack
@end
void mort_close(void *raw){@autoreleasepool{
 MortarTrack *d=(__bridge_transfer MortarTrack *)raw;
 [d.reader cancelReading];
}}
int mort_surface_format(void *raw){MortarTrack *d=(__bridge MortarTrack *)raw;return d.format;}
void *mort_open(const char *path,int mode,int *width,int *height,int *has_audio,double *duration){@autoreleasepool{
 MortarTrack *d=[MortarTrack new];
 int audio=mode==1;d.ten=mode==2;
 d.asset=[AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:[NSString stringWithUTF8String:path]] options:nil];
 d.audio=audio;d.track=[d.asset tracksWithMediaType:audio?AVMediaTypeAudio:AVMediaTypeVideo].firstObject;
 if(!d.track)return NULL;
 *duration=CMTimeGetSeconds(d.asset.duration);
 *has_audio=[d.asset tracksWithMediaType:AVMediaTypeAudio].count>0;
 if(!audio){*width=(int)d.track.naturalSize.width;*height=(int)d.track.naturalSize.height;}
 return (__bridge_retained void *)d;
}}
int mort_read(void *raw,double pos,unsigned char *out,int cap){@autoreleasepool{
 MortarTrack *d=(__bridge MortarTrack *)raw;
 if(!d.reader||(pos>=0&&(pos<d.last||pos>d.last+1.0))){
 [d.reader cancelReading];d.reader=[[AVAssetReader alloc] initWithAsset:d.asset error:NULL];
 NSDictionary *settings=d.audio?
 @{AVFormatIDKey:@(kAudioFormatLinearPCM),AVSampleRateKey:@48000,AVNumberOfChannelsKey:@2,AVLinearPCMBitDepthKey:@32,AVLinearPCMIsFloatKey:@YES,AVLinearPCMIsNonInterleaved:@NO}:
 @{(id)kCVPixelBufferPixelFormatTypeKey:@(d.ten?kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange:kCVPixelFormatType_32BGRA)};
 d.output=[[AVAssetReaderTrackOutput alloc] initWithTrack:d.track outputSettings:settings];
 if(![d.reader canAddOutput:d.output])return -1;
 [d.reader addOutput:d.output];
 if(pos>0){CMTime at=CMTimeMakeWithSeconds(pos,600000);d.reader.timeRange=CMTimeRangeFromTimeToTime(at,d.asset.duration);}
 if(![d.reader startReading])return -1;
 }else if(!d.audio&&pos>=d.last&&pos<d.until)return cap;
 for(int i=0;i<4096;i++){
 CMSampleBufferRef sample=[d.output copyNextSampleBuffer];
 if(!sample)return d.reader.status==AVAssetReaderStatusCompleted?0:-1;
 if(d.audio){
 CMBlockBufferRef b=CMSampleBufferGetDataBuffer(sample);
 size_t n=b?CMBlockBufferGetDataLength(b):0;
 int ok=n>0&&n<=cap&&CMBlockBufferCopyDataBytes(b,0,n,out)==0;
 CFRelease(sample);return ok?(int)n:-1;
 }
 d.last=CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample));
 double len=CMTimeGetSeconds(CMSampleBufferGetDuration(sample));
 d.until=d.last+(len>0?len:1.0/30);
 if(d.until<=pos){CFRelease(sample);continue;}
 CVPixelBufferRef image=CMSampleBufferGetImageBuffer(sample);
 if(!image||CVPixelBufferLockBaseAddress(image,kCVPixelBufferLock_ReadOnly)!=0){CFRelease(sample);return -1;}
 size_t w=CVPixelBufferGetWidth(image),h=CVPixelBufferGetHeight(image),step=CVPixelBufferGetBytesPerRow(image);
 if(d.ten){
    int valid=w*h*3==cap && !((w|h)&1) && CVPixelBufferGetPixelFormatType(image)==kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange && CVPixelBufferGetPlaneCount(image)==2;
    CFTypeRef tf=CVBufferGetAttachment(image,kCVImageBufferTransferFunctionKey,NULL);
    CFTypeRef matrix=CVBufferGetAttachment(image,kCVImageBufferYCbCrMatrixKey,NULL);
    d.format=tf&&CFEqual(tf,kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ)?4:matrix&&CFEqual(matrix,kCVImageBufferYCbCrMatrix_ITU_R_601_4)?5:3;
    for(size_t plane=0;valid&&plane<2;plane++){
        const unsigned char *ptr=CVPixelBufferGetBaseAddressOfPlane(image,plane);
        size_t stride=CVPixelBufferGetBytesPerRowOfPlane(image,plane),rows=plane?h/2:h;
        if(!ptr||stride<w*2||CVPixelBufferGetHeightOfPlane(image,plane)<rows){valid=0;break;}
        for(size_t y=0;y<rows;y++)memcpy(out+(y+(plane?h:0))*w*2,ptr+y*stride,w*2);
    }
    CVPixelBufferUnlockBaseAddress(image,kCVPixelBufferLock_ReadOnly);CFRelease(sample);return valid?cap:-1;
 }
 unsigned char *src=CVPixelBufferGetBaseAddress(image);
 if(w*h*4==cap&&src&&step>=w*4){
 for(size_t y=0;y<h;y++)memcpy(out+y*w*4,src+y*step,w*4);
 }else{CVPixelBufferUnlockBaseAddress(image,kCVPixelBufferLock_ReadOnly);CFRelease(sample);return -1;}
 CVPixelBufferUnlockBaseAddress(image,kCVPixelBufferLock_ReadOnly);CFRelease(sample);return w*h*4==cap?cap:-1;
 }
 return -1;
}}

#import <VideoToolbox/VideoToolbox.h>
// Deliver AVC access units and decoder configuration to Mortar's Rust muxer.
typedef struct {
 VTCompressionSessionRef session;
 int w,h,rate,index,main10;
 CMSampleBufferRef sample;
} VideoDevice;
static void receive_frame(void *ref,void *request,OSStatus status,VTEncodeInfoFlags flags,CMSampleBufferRef sample){
 VideoDevice *d=ref;
 if(!status&&sample&&CMSampleBufferDataIsReady(sample))d->sample=(CMSampleBufferRef)CFRetain(sample);
}
void mort_avc_close(VideoDevice *d){
 if(!d)return;
 if(d->session){VTCompressionSessionInvalidate(d->session);CFRelease(d->session);}
 if(d->sample)CFRelease(d->sample);
 free(d);
}
VideoDevice *mort_avc_open(int w,int h,int rate,int keyint,int candidate){@autoreleasepool{
 if(candidate!=0&&candidate!=4)return NULL;
 VideoDevice *d=calloc(1,sizeof(VideoDevice));
 if(!d)return NULL;
 d->w=w;d->h=h;d->rate=rate;d->main10=candidate==4;
 NSDictionary *require=@{(__bridge NSString *)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder:@YES};
 NSDictionary *format=@{(__bridge NSString *)kCVPixelBufferPixelFormatTypeKey:@(d->main10?kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange:kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange)};
 if(VTCompressionSessionCreate(NULL,w,h,d->main10?kCMVideoCodecType_HEVC:kCMVideoCodecType_H264,(__bridge CFDictionaryRef)require,(__bridge CFDictionaryRef)format,NULL,receive_frame,d,&d->session)){
 mort_avc_close(d);return NULL;
 }
 if(d->main10&&VTSessionSetProperty(d->session,kVTCompressionPropertyKey_ProfileLevel,kVTProfileLevel_HEVC_Main10_AutoLevel)){mort_avc_close(d);return NULL;}
 VTSessionSetProperty(d->session,kVTCompressionPropertyKey_RealTime,kCFBooleanTrue);
 VTSessionSetProperty(d->session,kVTCompressionPropertyKey_AllowFrameReordering,kCFBooleanFalse);
 VTSessionSetProperty(d->session,kVTCompressionPropertyKey_MaxKeyFrameInterval,(__bridge CFNumberRef)@(keyint));
 VTSessionSetProperty(d->session,kVTCompressionPropertyKey_MaxFrameDelayCount,(__bridge CFNumberRef)@0);
 if(VTCompressionSessionPrepareToEncodeFrames(d->session)){mort_avc_close(d);return NULL;}
 return d;
}}
int mort_avc_packet(VideoDevice *d,const uint8_t *src,uint8_t *out,int capacity,uint8_t *config,int *cfglen,int *sync){@autoreleasepool{
 CVPixelBufferRef frame=NULL;
 CVPixelBufferPoolRef pool=VTCompressionSessionGetPixelBufferPool(d->session);
 if(!pool||CVPixelBufferPoolCreatePixelBuffer(NULL,pool,&frame)!=0)return -1;
 if(CVPixelBufferLockBaseAddress(frame,0)){CFRelease(frame);return -1;}
 if(CVPixelBufferGetPlaneCount(frame)!=2){CVPixelBufferUnlockBaseAddress(frame,0);CFRelease(frame);return -1;}
 for(int plane=0;plane<2;plane++){
 size_t stride=CVPixelBufferGetBytesPerRowOfPlane(frame,plane);
 uint8_t *dst=CVPixelBufferGetBaseAddressOfPlane(frame,plane);
 size_t row=d->w*(d->main10?2:1);
 if(stride<row){CVPixelBufferUnlockBaseAddress(frame,0);CFRelease(frame);return -1;}
 for(int j=0;j<(d->h>>plane);j++){memcpy(dst+j*stride,src,row);src+=row;}
 }
 CVPixelBufferUnlockBaseAddress(frame,0);
 CMTime pts=CMTimeMake((int64_t)d->index++*1000,d->rate);
 OSStatus status=VTCompressionSessionEncodeFrame(d->session,frame,pts,CMTimeMake(1000,d->rate),NULL,NULL,NULL);
 CFRelease(frame);
 if(status||VTCompressionSessionCompleteFrames(d->session,pts)||!d->sample)return -1;
 CMSampleBufferRef sample=d->sample;d->sample=NULL;
 NSDictionary *atoms=(__bridge NSDictionary *)CMFormatDescriptionGetExtension(CMSampleBufferGetFormatDescription(sample),kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms);
 NSData *avcc=atoms[d->main10?@"hvcC":@"avcC"];
 NSArray *flags=(__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample,false);
 *sync=![[flags.firstObject objectForKey:(__bridge NSString *)kCMSampleAttachmentKey_NotSync] boolValue];
 CMBlockBufferRef data=CMSampleBufferGetDataBuffer(sample);
 size_t n=data?CMBlockBufferGetDataLength(data):0;
 int ok=n>0&&n<=capacity&&avcc.length>0&&avcc.length<=*cfglen&&CMBlockBufferCopyDataBytes(data,0,n,out)==0;
 if(ok){*cfglen=(int)avcc.length;memcpy(config,avcc.bytes,avcc.length);}
 CFRelease(sample);return ok?(int)n:-1;
}}

// Input and output use the same 48 kHz stereo layout as the MP4 sample entry.
typedef struct {const float *samples; UInt32 remaining;} MortarPcm;
static OSStatus mortar_audio_input(AudioConverterRef converter,UInt32 *packets,AudioBufferList *data,
 AudioStreamPacketDescription **descriptions,void *context){
 MortarPcm *cursor=context;
 UInt32 n=MIN(cursor->remaining,*packets);
 *packets=n;
 data->mNumberBuffers=1;
 data->mBuffers[0]=(AudioBuffer){2,n*8,(void*)cursor->samples};
 cursor->remaining-=n;cursor->samples+=2*n;
 return noErr;
}
AudioConverterRef mort_aac_open(void){
 AudioStreamBasicDescription in={0},out={0};
 in.mFormatID=kAudioFormatLinearPCM;
 in.mSampleRate=out.mSampleRate=48000;
 in.mChannelsPerFrame=out.mChannelsPerFrame=2;
 in.mFormatFlags=kAudioFormatFlagsNativeFloatPacked;
 in.mBytesPerPacket=in.mBytesPerFrame=8;
 in.mFramesPerPacket=1;in.mBitsPerChannel=32;
 out.mFormatID=kAudioFormatMPEG4AAC;
 out.mFormatFlags=kMPEG4Object_AAC_LC;
 out.mFramesPerPacket=1024;
 AudioConverterRef converter=NULL;
 if(AudioConverterNew(&in,&out,&converter)!=noErr)return NULL;
 UInt32 rate=160000,prime=kConverterPrimeMethod_None;
 if(AudioConverterSetProperty(converter,kAudioConverterEncodeBitRate,sizeof(rate),&rate)!=noErr ||
    AudioConverterSetProperty(converter,kAudioConverterPrimeMethod,sizeof(prime),&prime)!=noErr){
   AudioConverterDispose(converter);return NULL;
 }
 return converter;
}
int mort_aac_packet(AudioConverterRef converter,const float *samples,uint8_t *dst,int capacity){
 MortarPcm cursor={samples,1024};
 AudioBufferList out={0};out.mNumberBuffers=1;
 out.mBuffers[0]=(AudioBuffer){2,(UInt32)capacity,dst};
 UInt32 count=1;
 AudioStreamPacketDescription desc={0};
 OSStatus result=AudioConverterFillComplexBuffer(converter,mortar_audio_input,&cursor,&count,&out,&desc);
 if(result||count!=1||cursor.remaining||!out.mBuffers[0].mDataByteSize||out.mBuffers[0].mDataByteSize>capacity)return -1;
 return (int)out.mBuffers[0].mDataByteSize;
}
void mort_aac_close(AudioConverterRef converter){if(converter)AudioConverterDispose(converter);}
