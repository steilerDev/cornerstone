/**
 * A backup archive written by node-tar 7 (7.5.24), as bytes (#2405).
 *
 * The restore reads archives with node-tar 8, while every backup made before the upgrade was
 * written by tar 7. This fixture is the real output of `tar.create({ gzip, cwd, mode: 0o600 },
 * ['data'])` of tar 7, kept as base64 so that no test needs the tar 7 package. What tar 7 does
 * that a hand-written tar does not: PAX headers with `atime`, `ctime` and `SCHILY.*` records in
 * front of entries with long or non-ASCII names, a uid and gid in every header, and record
 * padding to a multiple of 10240 bytes.
 *
 * Contents (all invented):
 *   data/cornerstone.db                 SQLite file, every bundled migration recorded, items = ['from-tar7']
 *   data/notes.txt                      'notes written by tar 7'
 *   data/photos/a.jpg                   'photo written by tar 7'
 *   data/photos/<60 b>/<60 c>/<80 d>.jpg  'long path file' (path in a PAX header)
 *   data/photos/deep/Küche final (1).jpg  'unicode name' (path in a PAX header)
 */

const TAR7_BACKUP_BASE64 = [
  'H4sIAAAAAAACA+1cS3AcRxmeUVuPfTuxHcXvsWVbkvXqee1DZisoRjjGcvySKrhc0DWaaa0m3p1ZzfTIEjnlkAtwoEigyhc4woEL',
  'pxySQyoBquDGiUDBBao4kBOVwAFzoLpn15ZX27syemDj/spleUf/P/33/+rub8vtWMSaknYXEMKCaSoShGrBhBt/NqFIqqnqGjRM',
  'aEAJqppa0BXJlPYAUUisQIJwBybJJtL8+RRgo09VU4d5Iw91Q31MxqHxt/3Aw0FIfA9POou7Ef+8YXDib7SLvwl1mi8i/rse/1s3',
  '5lyClSU/qFlE0aX9kixLX1ao/UVJkvZtEO1p+SxvwYSiNHn/55nchxLIPpByv8g+yL0jCQgICAgICAgICAgICAjsJd7u7+kfHBqS',
  '314g1mIVo5pbCSzi+l644Z/g4s3ZmflZZX7m1blZZcMvlBHPqmFlfvbr88r1m5evzty8rVyZvT2uWPV61cUOskj8y9evzSuvL8zN',
  'KV+Z/erMwty8MuJYBBO3hkeGPf/e8OjoqAn6Bi8PyZLrOXgtXKm6BCMrIj77jDYapm74QM/iA3Qi03Lf4OCgHE/DJbgWsr96HjOd',
  'PVJGVh83ajRDD/K5z6Xc5yIhBAQEBAQEBAQEBAQEBAT+j5CSe04uBX5tglhBgZ7/zX0PpNyvcu/lUG4o+4/sb7LvZu9kxzP/znyU',
  '+W5mPnMs/ef0T9Nh+tX00dTfUu+n3kp9LXUw+dfkT5J+cjrZm/ht4gcJJ3F+4IuBTwa+N/DNgan+f/b/uv/d/uv9h/o+7bvfV+2b',
  '7P1X70e93+5d6D2374EIgICAwP8coybQdQhNiKy6i4h/F3vhZLhS1aCWn4DqBFQVCKfZnwkDXNAhNErIv+ehpchzQkTpX464roNL',
  'VLyIlv0aRsuu42APhdhmvC1HydDAZapUQOF6SHAN4VXsEbRo2XeX3GqVo1VUwQ2qlUdRiIMQ+a5jozBafBPbBEWeuxLxjNQgmKWa',
  'JhUPXWcdeT6yLYIrfrDO0fnSFLhNdQzkequ+a2Pk4LofugQtRk4FExT6UWDzRhybBAWqrSOrXkchJsT1Kjx3lCfAHSqsIce3oxp1',
  'RdX17obIIsSyl9kDsl7njXVhHLxB1dXHLUO27xHLJmjJxVWHN3ZpDNyiynDTNLFHgvVO486cB7YOoV5qNbthBvaIS+I3cBNhlCWC',
  'XkSW46D6sk985Acu9gjj/XnOHWHO1QsbZXlDFIbBNSqcR35QX7Y8dM8P7iL6FUHDTm4hnGOFoJsbbLMCbHHE4VkwQ8WNpqjn+Z0t',
  'U8+Ai1RDR45rBesNh4fEIhFPZWoIvEJVtNZocR18OnawilzPrkYODtGqRZDnE+RF/Eo7xSpNV9GSu8YUQuIHVgWjENcsj7g210Al',
  'NhAiElheWGUOQHfxOk9h+iRY0CHUSvFQ2HP8oJm5IbL9alTjOlA7wcpaK7K4hHRIOsEA0xDz+tVx1q+0OONWokaMOrtdPxYrFVoM',
  'ZI2Rp5Q/Cq5SpfymWVmegxxrldcNjrBuoMV514yzHWCLYKd7VY4fBiWqbmzIKpdfgC+z/NB0FOCVyA3wlrrb1CCLsqbRRh8FtMqX',
  '1ysu9ngK0y/FUVaR44Z2gKnLqXFbGUw9xMpEgw+bd81aQ1bNjzzCs+8gs08t0WWBoHrg2q5XoYnMUTh7AIzFCqx4udn9YvzeIluB',
  'UD3ASzjAns11r/4CSxy18DCOjRlXXY+rVNzPqk/No2U/CvGyX3XiftVYsfjRLOZiTRMtu8jBVXcVB+uIfgeLAuzg0K3wWmo+y5JV',
  'NVCAaVLTF8QlgVatasRP8kyspyMn8OvxsHVk12vdSjfNSlfVWufo4Dq3VaRYEqlqq07Tt3T14ehOJkGZ6sIWXW7zT7DmD1vXNp4b',
  'BpgbYBFZNomsKvN5XOgdG4vZD65QvQKquVXM/lcC9QD2HOzZ/DiP9rHtHMw/UuOJjveydgDNZuZ17I7T+5iLocF6T+tK2XknoQOW',
  '61Bv9KqmEvuqnqcEe9iqCbWm0sMxuTkusxyHalMj3gwyV+Mw7LDeJun5f+AzKfeH3Ae5+7l6biFXzh3OfpH9NPtB9vvZlexcdjgr',
  'ZX6feT9zP/NOppK5lDmRkdJ/Sn+c/mF6JX0tPZFOp/6S+mXqR6m3Ut9IlVMnUj3JPyY/Tv446ScvJY8n/p74XeJnie8knMRM4mQC',
  'DHwmDh4CAgICAgICe4ZBoMtt6D7zKLggc7g94xS4JHck8vTT4LLchbU7B27I3Sk6VQGzcic+Dp4Ht+WtkW9Th0FBbsu0TY6BO/IW',
  'abWJUfCGvCUObXwY3JK3QJiNTQFbfgJ27Hzs3U5U2Gg81Ta818hZcE3uSnINx+Fvy2idOwFmZD59dfYkuCh34KrOHAevyFxiaqgx',
  'tw4s1Ok4c7pRTqca47Tnl5QRsCBvhUw6GScgnzk6EVdDB5roeEOCzwkdOwOuyt0IoKNxkm6J7TlyBJTk9tTO4djDnXicl2PXcUib',
  'wYbrujI0L8WZwKVjDsXDcLiXgwfAmNxCtBxoaLRnVV6M/dyBQnkhTp1ufMn+hlgXciQXR60zE5JtCHWkPTJxkvE5jnTs8+6ERuoY',
  'KMs89iIZV3VbqiIR29mZlxgYAlfkLiREf7yibGIc+uKUbEcv9Maz684l7Isj3IE4AHFz4rEEPWfBjUR3SoDd/+D5BIeTZI3szsLb',
  '8f4HOoN86/0PBsxr4v6H7WIr9z+w0Cv3ApcQ7CmL6wqxAqUgNovPC1j9x8vOrl0D9OT3/+gmLIj7f/ai/jfG35p8s155Ovq/oRVE',
  '/9+L+LPQi/4v+r8fTi1uA1M72f+1gmrmRf/f6/7vYFzfjU3Ak6//hqEZIv57EX97G9i1+BuamX/W73/cqca6y/G/bq29hi0HB1NX',
  'PvnQXsbKkutZVWVEHd25zWCX/Z+u6a31ny9oUJHWRP3vev0beaVukeXypnWgXTokNUOx6c0VZbVQyhdLsGiUJqFZSGpQsRrP80Xa',
  'vCFMqgXl1sXXLs/dnnTwalnXkprWfOB6fllVi1oeFpNqsfnUowxdWU2qmlJxnbIKIaQvrm16saqE7rdwWdWoaNQULSkRpSbLSbGp',
  '+y/3f9y47/L5TzVa939QhXlx/tuL+o881/YdrNDSEdXw/OHR+u/sMB41ji71n1fVlvrXdVPVxPq/F/WvacXNG4BtEQHbOVHsShLu',
  '/K6lsJ1di/FU7Vr2IFrd1/9W/tfU1IL6jK//z8j5r+p7FdYAlCW3KnYAAgICAs8N/gPQdEkCAGgAAA==',
].join('');

export const TAR7_LONG_PATH = `photos/${'b'.repeat(60)}/${'c'.repeat(60)}/${'d'.repeat(80)}.jpg`;
export const TAR7_UNICODE_PATH = 'photos/deep/Küche final (1).jpg';

/** The gzipped tar, as node-tar 7 wrote it. */
export function tar7BackupArchive(): Buffer {
  return Buffer.from(TAR7_BACKUP_BASE64, 'base64');
}
