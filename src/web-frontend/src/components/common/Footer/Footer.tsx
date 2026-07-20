import React from 'react';
import './Footer.css';

const Footer: React.FC = () => {
  return (
    <footer className="enterprise-footer">
      <div className="footer-grid">
        {/* 品牌栏 */}
        <div className="footer-brand">
          <a href="/" className="footer-logo">
            <span className="logo-icon">3</span>
            Web3D Studio
          </a>
          <p className="footer-description">
            企业级3D高斯泼溅展示平台。轻松创建、管理和展示您的3D内容，
            支持多种3D格式和交互式体验。
          </p>
          <div className="footer-social">
            <a href="https://github.com" target="_blank" rel="noopener" title="GitHub">GH</a>
            <a href="#" title="Twitter">TW</a>
            <a href="#" title="Discord">DC</a>
            <a href="#" title="Email">@</a>
          </div>
        </div>

        {/* 产品 */}
        <div className="footer-column">
          <h4>产品</h4>
          <ul className="footer-links">
            <li><a href="/gallery">3D 画廊</a></li>
            <li><a href="/showcase">展示案例</a></li>
            <li><a href="/upload">上传模型</a></li>
            <li><a href="/pricing">定价方案</a></li>
          </ul>
        </div>

        {/* 资源 */}
        <div className="footer-column">
          <h4>资源</h4>
          <ul className="footer-links">
            <li><a href="/docs">文档中心</a></li>
            <li><a href="/api">API 参考</a></li>
            <li><a href="/tutorials">教程指南</a></li>
            <li><a href="/blog">博客</a></li>
          </ul>
        </div>

        {/* 公司 */}
        <div className="footer-column">
          <h4>公司</h4>
          <ul className="footer-links">
            <li><a href="/about">关于我们</a></li>
            <li><a href="/contact">联系方式</a></li>
            <li><a href="/careers">加入我们</a></li>
            <li><a href="/privacy">隐私政策</a></li>
          </ul>
        </div>
      </div>

      {/* 底部栏 */}
      <div className="footer-bottom">
        <span>&copy; {new Date().getFullYear()} Web3D Studio. All rights reserved.</span>
        <div className="footer-bottom-links">
          <a href="/terms">服务条款</a>
          <a href="/privacy">隐私政策</a>
          <a href="/cookies">Cookie 设置</a>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
