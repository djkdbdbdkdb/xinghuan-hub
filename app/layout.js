export const metadata = {
  title: "星环中枢",
  description: "人在中枢，多个助手沿星环签到、协作并交换情报",
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
