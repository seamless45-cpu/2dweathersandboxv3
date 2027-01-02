#version 300 es
precision highp float;

layout(location = 0) in vec2 vertPosition;
layout(location = 1) in vec2 vertTexCoord;

// Keep the post-processing interface to one highp varying. Some mobile drivers
// reject links when unused vertex outputs change the varying layout or when the
// stages infer different precisions. Bloom computes neighbor UVs from texCoord
// and texelSize instead.
out highp vec2 texCoord;

void main()
{
  texCoord = vertTexCoord;
  gl_Position = vec4(vertPosition, 0.0, 1.0);
}
