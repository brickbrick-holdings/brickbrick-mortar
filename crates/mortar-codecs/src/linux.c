// Read through the system media service installed with WebKitGTK.
#include <gst/gst.h>
#include <gst/video/video.h>
#include <string.h>
#include <gst/app/gstappsink.h>
typedef struct {GstElement *player,*sink;gint64 pts,duration;int started,ten,format;} Decoder;
int mort_surface_format(Decoder *d){return d->format;}
void mort_close(Decoder *d){
 if(!d)return;
 if(d->player){gst_element_set_state(d->player,GST_STATE_NULL);gst_object_unref(d->player);}
 if(d->sink)gst_object_unref(d->sink);
 g_free(d);
}
Decoder *mort_open(const char *path,int mode,int *width,int *height,int *has_audio,double *duration){
 if(!gst_init_check(NULL,NULL,NULL))return NULL;
 Decoder *d=g_new0(Decoder,1);
 int audio=mode==1;d->ten=mode==2;
 d->player=gst_element_factory_make("playbin",NULL);
 d->sink=gst_element_factory_make("appsink",NULL);
 if(!d->player||!d->sink)goto fail;
 gst_object_ref_sink(d->player);gst_object_ref_sink(d->sink);
 char *uri=gst_filename_to_uri(path,NULL);
 if(!uri)goto fail;
 GstCaps *caps=gst_caps_from_string(audio?"audio/x-raw,format=F32LE,rate=48000,channels=2,layout=interleaved":d->ten?"video/x-raw,format=P010_10LE":"video/x-raw,format=RGBA");
 g_object_set(d->sink,"caps",caps,"sync",FALSE,"max-buffers",3u,NULL);
 gst_caps_unref(caps);
 GstElement *unused=gst_element_factory_make("fakesink",NULL);
 if(!unused){g_free(uri);goto fail;}
 g_object_set(d->player,"uri",uri,"flags",3,audio?"audio-sink":"video-sink",d->sink,audio?"video-sink":"audio-sink",unused,NULL);
 g_free(uri);
 if(gst_element_set_state(d->player,GST_STATE_PAUSED)==GST_STATE_CHANGE_FAILURE)goto fail;
 if(gst_element_get_state(d->player,NULL,NULL,10*GST_SECOND)!=GST_STATE_CHANGE_SUCCESS)goto fail;
 gint64 ns=0;
 if(!gst_element_query_duration(d->player,GST_FORMAT_TIME,&ns))goto fail;
 *duration=(double)ns/GST_SECOND;
 gint count=0;g_object_get(d->player,"n-audio",&count,NULL);*has_audio=count>0||audio;
 gint streams=0;g_object_get(d->player,audio?"n-audio":"n-video",&streams,NULL);if(!streams)goto fail;
 GstSample *sample=gst_app_sink_try_pull_preroll(GST_APP_SINK(d->sink),2*GST_SECOND);
 if(!sample)goto fail;
 const GstStructure *s=gst_caps_get_structure(gst_sample_get_caps(sample),0);
 if(!audio){gst_structure_get_int(s,"width",width);gst_structure_get_int(s,"height",height);}
 gst_sample_unref(sample);return d;
fail: mort_close(d);return NULL;
}
int mort_read(Decoder *d,double pos,unsigned char *out,int cap){
 gint64 goal=pos*GST_SECOND;
 if(!d->started&&pos>0 || d->started&&pos>=0&&(goal<d->pts||goal-d->pts>GST_SECOND)){
 if(!gst_element_seek_simple(d->player,GST_FORMAT_TIME,GST_SEEK_FLAG_FLUSH|GST_SEEK_FLAG_ACCURATE,goal))return -1;
 }
 if(!d->started){gst_element_set_state(d->player,GST_STATE_PLAYING);d->started=1;}
 else if(pos>=0&&goal>=d->pts&&goal<d->pts+d->duration)return cap;
 for(int i=0;i<4096;i++){
 GstSample *s=gst_app_sink_try_pull_sample(GST_APP_SINK(d->sink),10*GST_SECOND);
 if(!s)return gst_app_sink_is_eos(GST_APP_SINK(d->sink))?0:-1;
 GstBuffer *b=gst_sample_get_buffer(s);
 d->pts=GST_BUFFER_PTS_IS_VALID(b)?GST_BUFFER_PTS(b):goal;
 d->duration=GST_BUFFER_DURATION_IS_VALID(b)?GST_BUFFER_DURATION(b):1;
 if(pos<0||goal<d->pts+d->duration){
 if(d->ten){
    GstVideoInfo info;
    GstVideoFrame view;
    if(!gst_video_info_from_caps(&info,gst_sample_get_caps(s))||GST_VIDEO_INFO_FORMAT(&info)!=GST_VIDEO_FORMAT_P010_10LE||
       (guint64)info.width*info.height*3!=cap||((info.width|info.height)&1)||
       !gst_video_frame_map(&view,&info,b,GST_MAP_READ)){gst_sample_unref(s);return -1;}
    d->format=info.colorimetry.transfer==GST_VIDEO_TRANSFER_SMPTE2084?4:info.colorimetry.matrix==GST_VIDEO_COLOR_MATRIX_BT601?5:3;
    int valid=1;
    for(int plane=0;plane<2;plane++){
        const guint8 *ptr=GST_VIDEO_FRAME_PLANE_DATA(&view,plane);
        int stride=GST_VIDEO_FRAME_PLANE_STRIDE(&view,plane);
        if(!ptr||stride<info.width*2){valid=0;break;}
        for(int y=0;y<(plane?info.height/2:info.height);y++)
            memcpy(out+(gsize)(y+(plane?info.height:0))*info.width*2,ptr+(gsize)y*stride,info.width*2);
    }
    gst_video_frame_unmap(&view);gst_sample_unref(s);return valid?cap:-1;
 }
 gsize size=gst_buffer_get_size(b);
 int n=size>cap?-1:(int)gst_buffer_extract(b,0,out,size);
 gst_sample_unref(s);return n;
 }
 gst_sample_unref(s);
 }
 return -1;
}

#include <gst/app/gstappsrc.h>
// Try the next available driver only before the first muxed packet.
typedef struct {GstElement *pipeline,*src,*sink;int bytes,rate;guint64 index;} VideoDevice;
void mort_avc_close(VideoDevice *d){
 if(!d)return;
 if(d->pipeline){gst_element_set_state(d->pipeline,GST_STATE_NULL);gst_object_unref(d->pipeline);}
 if(d->src)gst_object_unref(d->src);
 if(d->sink)gst_object_unref(d->sink);
 g_free(d);
}
VideoDevice *mort_avc_open(int w,int h,int rate,int keyint,int candidate){
 if(w%4||!gst_init_check(NULL,NULL,NULL))return NULL;
 static const char *plugins[]={"vah264enc","vaapih264enc","nvh264enc","x264enc","vah265enc","nvh265enc"};
 static const char *options[]={"vah264enc b-frames=0 key-int-max=%d","vaapih264enc max-bframes=0 keyframe-period=%d","nvh264enc bframes=0 zerolatency=true gop-size=%d","x264enc bframes=0 tune=zerolatency speed-preset=veryfast key-int-max=%d","vah265enc b-frames=0 key-int-max=%d","nvh265enc bframes=0 zerolatency=true gop-size=%d"};
 if(candidate<0||candidate>5||keyint<1)return NULL;
 int main10=candidate>=4;
 GstElementFactory *available=gst_element_factory_find(plugins[candidate]);
 if(!available)return NULL;
 gst_object_unref(available);
 VideoDevice *d=g_new0(VideoDevice,1);
 d->bytes=w*h*3/(main10?1:2);d->rate=rate;
 GError *error=NULL;
 char *encoder=g_strdup_printf(options[candidate],keyint);
 char *pipeline=g_strdup_printf(main10?"appsrc name=source format=time is-live=true ! %s ! h265parse ! video/x-h265,stream-format=hvc1,profile=main-10,alignment=au ! appsink name=out sync=false async=false":"appsrc name=source format=time is-live=true ! %s ! h264parse ! video/x-h264,stream-format=avc,alignment=au ! appsink name=out sync=false async=false",encoder);
 g_free(encoder);
 d->pipeline=gst_parse_launch(pipeline,&error);
 g_free(pipeline);
 if(error||!d->pipeline){g_clear_error(&error);mort_avc_close(d);return NULL;}
 d->src=gst_bin_get_by_name(GST_BIN(d->pipeline),"source");
 d->sink=gst_bin_get_by_name(GST_BIN(d->pipeline),"out");
 GstCaps *caps=gst_caps_new_simple("video/x-raw","format",G_TYPE_STRING,main10?"P010_10LE":"NV12","width",G_TYPE_INT,w,"height",G_TYPE_INT,h,"framerate",GST_TYPE_FRACTION,rate,1000,NULL);
 gst_app_src_set_caps(GST_APP_SRC(d->src),caps);
 gst_caps_unref(caps);
 if(gst_element_set_state(d->pipeline,GST_STATE_PLAYING)==GST_STATE_CHANGE_FAILURE){mort_avc_close(d);return NULL;}
 return d;
}
int mort_avc_packet(VideoDevice *d,const guint8 *src,guint8 *out,int cap,guint8 *config,int *cfglen,int *sync){
 GstBuffer *buf=gst_buffer_new_allocate(NULL,d->bytes,NULL);
 gst_buffer_fill(buf,0,src,d->bytes);
 GST_BUFFER_PTS(buf)=gst_util_uint64_scale(d->index++,GST_SECOND*1000,d->rate);
 GST_BUFFER_DURATION(buf)=gst_util_uint64_scale(1000,GST_SECOND,d->rate);
 if(gst_app_src_push_buffer(GST_APP_SRC(d->src),buf)!=GST_FLOW_OK)return -1;
 GstSample *sample=gst_app_sink_try_pull_sample(GST_APP_SINK(d->sink),3*GST_SECOND);
 if(!sample)return -1;
 GstBuffer *payload=gst_sample_get_buffer(sample);
 *sync=!GST_BUFFER_FLAG_IS_SET(payload,GST_BUFFER_FLAG_DELTA_UNIT);
 const GstStructure *s=gst_caps_get_structure(gst_sample_get_caps(sample),0);
 const GValue *codec=gst_structure_get_value(s,"codec_data");
 GstBuffer *header=codec?gst_value_get_buffer(codec):NULL;
 int n=-1;
 if(header&&gst_buffer_get_size(header)<=*cfglen&&gst_buffer_get_size(payload)<=cap){
 *cfglen=(int)gst_buffer_extract(header,0,config,*cfglen);
 n=(int)gst_buffer_extract(payload,0,out,cap);
 }
 gst_sample_unref(sample);return n;
}
