// Read through the system media service installed with WebKitGTK.
#include <gst/gst.h>
#include <gst/app/gstappsink.h>
typedef struct {GstElement *player,*sink;gint64 pts,duration;int started;} Decoder;
void mort_close(Decoder *d){
 if(!d)return;
 if(d->player){gst_element_set_state(d->player,GST_STATE_NULL);gst_object_unref(d->player);}
 if(d->sink)gst_object_unref(d->sink);
 g_free(d);
}
Decoder *mort_open(const char *path,int audio,int *width,int *height,int *has_audio,double *duration){
 if(!gst_init_check(NULL,NULL,NULL))return NULL;
 Decoder *d=g_new0(Decoder,1);
 d->player=gst_element_factory_make("playbin",NULL);
 d->sink=gst_element_factory_make("appsink",NULL);
 if(!d->player||!d->sink)goto fail;
 gst_object_ref_sink(d->player);gst_object_ref_sink(d->sink);
 char *uri=gst_filename_to_uri(path,NULL);
 if(!uri)goto fail;
 GstCaps *caps=gst_caps_from_string(audio?"audio/x-raw,format=F32LE,rate=48000,channels=2,layout=interleaved":"video/x-raw,format=RGBA");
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
 gsize size=gst_buffer_get_size(b);
 int n=size>cap?-1:(int)gst_buffer_extract(b,0,out,size);
 gst_sample_unref(s);return n;
 }
 gst_sample_unref(s);
 }
 return -1;
}
