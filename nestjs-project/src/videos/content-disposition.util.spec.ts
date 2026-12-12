import { attachmentDisposition } from './content-disposition.util';

describe('attachmentDisposition', () => {
  it.each([
    ['holiday.mov', 'attachment; filename="holiday.mp4"'],
    ['clip.final.webm', 'attachment; filename="clip.final.mp4"'],
    ['no-extension', 'attachment; filename="no-extension.mp4"'],
    ['.mp4', 'attachment; filename=".mp4.mp4"'],
    ['   .mkv', 'attachment; filename="video.mp4"'],
  ])('should name %p as an .mp4 attachment', (input, expected) => {
    expect(attachmentDisposition(input)).toBe(expected);
  });

  it('should add an RFC 5987 filename* for non-ASCII names', () => {
    expect(attachmentDisposition('férias.mp4')).toBe(
      `attachment; filename="f_rias.mp4"; filename*=UTF-8''f%C3%A9rias.mp4`,
    );
  });

  it('should keep quotes, backslashes and control characters out of the quoted value', () => {
    expect(attachmentDisposition('a"b\\c\r\nd.mp4')).toBe(
      `attachment; filename="a_b_c__d.mp4"; filename*=UTF-8''a%22b%5Cc%0D%0Ad.mp4`,
    );
  });
});
