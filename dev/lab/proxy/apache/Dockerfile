FROM httpd:2.4.62-alpine
COPY proxy.conf proxy-open.conf /usr/local/apache2/conf/
EXPOSE 8080
CMD ["httpd", "-DFOREGROUND", "-f", "/usr/local/apache2/conf/proxy.conf"]
