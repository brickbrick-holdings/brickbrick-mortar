// AVFoundation bridge. The serial Rust reader owns one retained handle.
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
@interface MortarTrack : NSObject
@property(nonatomic,strong) AVURLAsset *asset;
@property(nonatomic,strong) AVAssetTrack *track;
@property(nonatomic,strong) AVAssetReader *reader;
@property(nonatomic,strong) AVAssetReaderTrackOutput *output;
@property BOOL audio;
@property double last;
@property double until;
@end
@implementation MortarTrack
@end
void mort_close(void *raw){@autoreleasepool{
 MortarTrack *d=(__bridge_transfer MortarTrack *)raw;
 [d.reader cancelReading];
}}
void *mort_open(const char *path,int audio,int *width,int *height,int *has_audio,double *duration){@autoreleasepool{
 MortarTrack *d=[MortarTrack new];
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
 @{(id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA)};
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
 unsigned char *src=CVPixelBufferGetBaseAddress(image);
 if(w*h*4==cap)for(size_t y=0;y<h;y++)for(size_t x=0;x<w;x++){
 unsigned char *s=src+y*step+x*4,*t=out+(y*w+x)*4;
 t[0]=s[2];t[1]=s[1];t[2]=s[0];t[3]=255;
 }
 CVPixelBufferUnlockBaseAddress(image,kCVPixelBufferLock_ReadOnly);CFRelease(sample);return w*h*4==cap?cap:-1;
 }
 return -1;
}}
